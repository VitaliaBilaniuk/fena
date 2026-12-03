# Architecture

## Proposed production architecture

```mermaid
flowchart LR
    subgraph Client
        SPA["React SPA<br/>(browser, any device)"]
    end

    CDN["CDN<br/>static assets"]
    LB["Load balancer / API gateway<br/>TLS, rate limiting, auth"]

    subgraph App["Application tier (containers, autoscaled)"]
        API["API service × N<br/>stateless HTTP<br/>validate, price, write, enqueue"]
        WRK["Worker service × M<br/>expiry · emails · refunds<br/>(no HTTP traffic)"]
    end

    subgraph Data
        PG[("PostgreSQL (primary + standby)<br/>orders, stock, coupons<br/>+ pg-boss job tables")]
    end

    subgraph External["Third parties"]
        PSP["Payment provider<br/>(Stripe/Adyen)"]
        ESP["Email provider<br/>(SES/Postmark)"]
    end

    OBS["Logs · metrics · traces · alerts"]

    SPA -->|static files| CDN
    SPA -->|"/api (JSON over HTTPS)"| LB --> API
    API -->|"SQL transactions<br/>(business write + job insert)"| PG
    WRK -->|"fetch jobs (SKIP LOCKED),<br/>update state"| PG
    WRK -->|send email| ESP
    WRK -->|refund| PSP
    PSP -.->|"payment webhooks<br/>(replaces simulated /payments)"| LB
    API -.-> OBS
    WRK -.-> OBS
```

### Components and responsibilities

| Component | Responsibility | Scaling / failure behaviour |
|---|---|---|
| **React SPA** | Shop, checkout, orders list, order details and actions. Shows server-calculated prices only. | Static files on a CDN. Polls order state while background work is in progress. |
| **API service** | Validates requests, applies business rules, writes orders inside DB transactions, and enqueues jobs in the same transaction. Never calls slow third parties inside a request. | Stateless, so any number of instances can run behind the load balancer. Graceful shutdown on `SIGTERM`. Liveness and readiness probes. |
| **Worker service** | Everything that must not depend on a user request: expiring unpaid orders (a delayed job per order plus a once-a-minute sweeper), sending emails, processing refunds. | Scales separately from the API. pg-boss hands each job to exactly one worker and retries with exponential backoff. Jobs that exhaust their retries go to dead-letter queues. All handlers are idempotent, so a crash or a duplicate job is safe. |
| **PostgreSQL** | Source of truth for orders, stock, coupons and customer counters. Also stores the job queue (pg-boss), which makes "business change + job" a single atomic commit. Its clock is the single time source for deadlines. | Managed HA (primary + standby), automated backups and PITR. A read replica can serve order lists later. |
| **Payment provider** | Takes payments and refunds. | In production, payment success arrives via a signed webhook, which is deduplicated by event id. Refund calls carry our refund id as the idempotency key. |
| **Email provider** | Delivers transactional email. | Called only from workers, with retries. A provider outage delays emails but never affects orders or payments. |

## Key flows

### Payment → confirmation email (email can never delay or undo a payment)

```mermaid
sequenceDiagram
    participant UI as Browser
    participant API
    participant DB as PostgreSQL
    participant W as Worker
    participant ESP as Email provider
    UI->>API: POST /orders/:id/payments
    API->>DB: BEGIN, lock order row
    API->>DB: check pending + not past expires_at
    API->>DB: insert payment_attempt, mark paid, redeem coupon,<br/>completed_orders_count+1,<br/>insert notification row + email job
    API->>DB: COMMIT (all or nothing)
    API-->>UI: 200 paid (no email I/O on this path)
    W->>DB: fetch email job
    W->>ESP: send (idempotency key = notification id)
    alt provider error
        W->>DB: record error. Job retried with backoff (5s → 10m cap)
    else sent
        W->>DB: notification = sent
    end
    Note over W,DB: retries exhausted → dead-letter → notification "failed",<br/>visible in the UI and re-sendable. Never silently lost.
```

### Order expiry (no dependency on the browser)

```mermaid
sequenceDiagram
    participant API
    participant DB as PostgreSQL
    participant W as Worker
    API->>DB: create order + reserve stock/coupon<br/>+ delayed job (startAfter = expires_at), one transaction
    Note over DB: 10 minutes pass. The browser may be closed.
    W->>DB: delayed job fires → lock order<br/>WHERE payment_status='pending' AND expires_at <= now()
    W->>DB: expired/cancelled, restock, release coupon,<br/>abandoned_orders_count+1
    Note over W,DB: Safety net: cron sweep every minute expires any overdue order<br/>(lost job, worker downtime). Both paths are idempotent.
    Note over API,DB: Payment path also checks expires_at under the same row lock,<br/>so a late payment is rejected even if the worker is behind.
```

## Local implementation vs production

| | Local (this repo) | Production |
|---|---|---|
| API, worker | ✅ **Implemented** as two separate processes from one codebase (`dev:api`, `dev:worker`) | Same code, deployed as two container services |
| PostgreSQL | ✅ **Implemented** (Docker Compose) | Managed Postgres (e.g. RDS/Cloud SQL) with HA, backups, PITR, connection pooling (PgBouncer/RDS Proxy) |
| Job queue, delayed jobs, cron, retries, dead letters | ✅ **Implemented** with pg-boss | Same. If job volume outgrows Postgres, switch to SQS/RabbitMQ and add an outbox relay. Handlers stay unchanged |
| Payments | 🟡 **Simulated**: the customer picks success or failure via `POST /payments` | Hosted checkout / payment intents. A **webhook** handler replaces the simulated endpoint and performs the same idempotent `pending → paid` transition |
| Refunds | 🟡 **Simulated** provider (random transient failures, delay) behind the `RefundProvider` interface | Real PSP refund API (and refund webhooks) |
| Emails | 🟡 **Simulated** provider (logs and random failures) behind the `EmailSender` interface. Email bodies are shown on the order page | SES/Postmark, HTML templates, bounce handling |
| Load balancer, CDN, TLS | ⛔ **Not needed locally** (Vite dev server proxies `/api`) | Required |
| Authentication | ⛔ **Out of scope**: orders are identified by email, and the order list is unauthenticated | Required. Customers see only their own orders, and admin views need roles |
| Observability | 🟡 Structured JSON logs (pino) with request ids; health endpoints | Log aggregation, metrics (queue depth, job failures, expiry lag), tracing, alerting |
