# Architecture

## Proposed production architecture

```mermaid
flowchart LR
    SPA["React SPA"]
    CDN["CDN<br/>static assets"]
    LB["Load balancer<br/>TLS, rate limiting, auth"]

    subgraph App["Application tier (containers, autoscaled)"]
        API["API × N<br/>validate, price, write, enqueue"]
        WRK["Worker × M<br/>expiry · emails · refunds"]
    end

    PG[("PostgreSQL (primary + standby)<br/>orders, stock, coupons<br/>+ pg-boss job tables")]
    PSP["Payment provider"]
    ESP["Email provider"]
    OBS["Logs · metrics · alerts"]

    SPA -->|static files| CDN
    SPA -->|"/api JSON over HTTPS"| LB --> API
    API -->|"one transaction:<br/>business write + job"| PG
    WRK -->|"fetch jobs (SKIP LOCKED),<br/>update state"| PG
    WRK --> ESP
    WRK -->|refund| PSP
    PSP -.->|"payment webhooks<br/>(replace simulated /payments)"| LB
    API -.-> OBS
    WRK -.-> OBS
```

| Component | Responsibility | Scaling and failure behaviour |
|---|---|---|
| **React SPA** | Shop, checkout, order list and details. Shows only prices calculated by the server. | Served from a CDN. Polls while background work is in progress. |
| **API** | Validates requests, applies business rules, and writes the order change and its job in one transaction. Never calls third parties during a request. | Stateless, so it scales horizontally. Graceful shutdown; liveness and readiness probes. |
| **Worker** | Everything that mustn't depend on a request: expiry (a delayed job per order plus a sweep every minute), emails and refunds. | Scales separately from the API. Each job goes to one worker and is retried with backoff; jobs that keep failing go to a dead-letter queue. Handlers are idempotent. |
| **PostgreSQL** | Source of truth and the job queue, so "business change + job" is one atomic commit. Its clock decides deadlines. | Managed HA, backups and point-in-time recovery; a read replica later if needed. |
| **Payment / email providers** | Payments, refunds and transactional email. | Called only from workers, with idempotency keys, so an outage delays them but never affects an order. |

## Key flows

### Payment → confirmation email

```mermaid
sequenceDiagram
    participant UI as Browser
    participant API
    participant DB as PostgreSQL
    participant W as Worker
    participant ESP as Email provider
    UI->>API: POST /orders/:id/payments
    API->>DB: BEGIN, lock order, check pending and before expires_at
    API->>DB: mark paid, redeem coupon, count completed order,<br/>insert notification + email job
    API->>DB: COMMIT
    API-->>UI: 200 paid (no email I/O on this path)
    W->>DB: fetch email job
    W->>ESP: send (idempotency key = notification id)
    alt provider error
        W->>DB: record error, retry with backoff (5s → 10 min cap, ~1h total)
    else sent
        W->>DB: notification = sent
    end
    Note over W,DB: Retries exhausted → dead letter → notification "failed",<br/>visible in the UI and re-sendable. Never silently lost.
```

### Order expiry (independent of the browser)

```mermaid
sequenceDiagram
    participant API
    participant DB as PostgreSQL
    participant W as Worker
    API->>DB: create order, reserve stock and coupon,<br/>delayed job at expires_at (one transaction)
    Note over DB: 10 minutes pass. The browser may be closed.
    W->>DB: lock order WHERE pending AND expires_at <= now()
    W->>DB: expire, restock, release coupon, count abandoned order
    Note over W,DB: Safety net: a sweep every minute expires anything missed.<br/>Payment also checks expires_at under the same lock.
```

## Local implementation vs production

| | Local (this repo) | Production |
|---|---|---|
| API, worker | ✅ **Implemented** as two processes from one codebase | Two container services |
| PostgreSQL | ✅ **Implemented** (Docker Compose) | Managed Postgres with HA, backups and connection pooling |
| Queue, delayed jobs, cron, retries, dead letters | ✅ **Implemented** with pg-boss | Same; SQS/RabbitMQ plus an outbox relay if volume demands it |
| Payments | 🟡 **Simulated**: the user picks success or failure | Payment intents plus a signed webhook doing the same `pending → paid` transition |
| Refunds, emails | 🟡 **Simulated** providers (random failures) behind interfaces | Payment provider refund API; SES/Postmark |
| Load balancer, CDN, TLS | ⛔ **Not needed locally** (Vite proxies `/api`) | Required |
| Authentication | ⛔ **Out of scope** | Required |
| Observability | 🟡 Structured JSON logs and health endpoints | Log aggregation, metrics (queue depth, failures, expiry lag), alerts |
