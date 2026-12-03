# Fena — Orders module

Orders module for an e-commerce app: customers browse products, place orders (with coupons, VAT and stock reservation), simulate payments, get confirmation emails and request refunds. Unpaid orders expire after 10 minutes, handled entirely server-side.

**Stack:** Node.js 24 + TypeScript (Fastify, Kysely) · React 19 (Vite, TanStack Query) · PostgreSQL 17 · pg-boss (Postgres-backed job queue) · Vitest

| Document | Contents |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Production architecture diagram, components, data flows; implemented vs simulated |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Technical decisions, business assumptions, known limitations |
| [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md) | What's needed to run this in production |
| [docs/AI_USAGE.md](docs/AI_USAGE.md) | How AI was used during development, with examples |

---

## Running locally

**Prerequisites:** Node.js ≥ 22.12 (24 LTS recommended, `nvm use` reads `.nvmrc`), Docker.

```bash
npm install                 # installs server + web workspaces
cp .env.example .env        # optional — defaults work out of the box
npm run db:up               # Postgres 17 in Docker (port 5432)
npm run db:migrate          # app schema + job queue schema
npm run db:seed             # customers & products (initial data)
```

Then start the three processes, each in its own terminal:

```bash
npm run dev:api             # HTTP API          → http://localhost:3000
npm run dev:worker          # background worker  (expiry, emails, refunds)
npm run dev:web             # React app         → http://localhost:5173
```

Open **http://localhost:5173**.

Useful extras:

- `npm run db:reset`: wipes all orders and restores the initial stock and coupons.
- `ORDER_PAYMENT_TTL_SECONDS=60 npm run dev:api`: shortens the payment window so you can watch expiry happen. Set the same value for the worker too.
- `EMAIL_FAILURE_RATE` / `REFUND_FAILURE_RATE` (default `0.3` / `0.2`): how often the simulated providers fail, so retries show up in the order timeline. Set them to `0` for a quiet demo.

### Tests

```bash
npm run db:up   # tests use a separate `fena_test` database (created automatically)
npm test        # server (unit + integration + worker) and web tests
```

## Demo walkthrough

On the checkout page, open **"Demo accounts"** to fill in a seeded email or coupon with one click.

| Customer | Delivers to / pays in | Coupons |
|---|---|---|
| alice@example.com | GB (20% VAT) / GBP | `WELCOME10` 10% all · `FURNITURE20` 20% furniture · `SUMMER15` expired |
| sean@example.ie | IE (23% VAT) / EUR | `TECH15` 15% electronics |
| bob@example.com | GB / GBP | none |
| aoife@example.ie | IE / EUR | `LOYAL12.5` 12.5% all |
| emma@example.com | GB (20% VAT) / **EUR** | `WELCOME10` (same code as Alice's, separate coupon) |

Things worth trying:

1. **Pricing:** Alice + Oak Dining Table + Desk Lamp + `FURNITURE20`. Only the table is discounted, and VAT is charged on the discounted price.
2. **Currency rules:** the USB-C Hub has no EUR price, so Seán can't order it. The Irish Linen Throw has no GBP price.
3. **Stock:** the Ceramic Plant Pot has 1 unit. Once an order holds it, the next checkout gets "out of stock". The Walnut Bookshelf (0 stock) can be backordered. The Mechanical Keyboard can't.
4. **Payments:** "Simulate declined card" keeps the order payable. "Pay" confirms it and queues the confirmation email. Watch the email retry in the timeline.
5. **Expiry:** leave an order unpaid. With the default settings it expires after 10 minutes, even with the browser closed. Its stock and coupon are released.
6. **Refunds:** "Request full refund" on a paid order. The refund is processed asynchronously and may retry, then a refund email is sent.

## API overview

| Method & path | Purpose |
|---|---|
| `GET /api/products` | Catalogue |
| `POST /api/orders/quote` | Price preview (same rules as create, reserves nothing) |
| `POST /api/orders` | Create order. Optional `Idempotency-Key` header |
| `GET /api/orders?email=&paymentStatus=&cursor=` | List orders (newest first, cursor pagination) |
| `GET /api/orders/:id` | Order details, incl. `availableActions`, emails, timeline |
| `POST /api/orders/:id/payments` `{ outcome: "success" \| "failure" }` | Simulated payment attempt. Optional `Idempotency-Key` |
| `POST /api/orders/:id/refund` | Request a full refund (202, processed async) |
| `POST /api/orders/:id/notifications/:nid/retry` | Re-send an email that failed after all retries |
| `GET /health/live`, `GET /health/ready` | Liveness / readiness probes |

Errors have a single shape: `{ "error": { "code": "COUPON_EXPIRED", "message": "...", "details": {...} } }`.

## Project structure

```
server/src
  api/            HTTP entrypoint (Fastify app, error handling, health checks)
  worker/         Worker entrypoint + queue → handler registration
  domain/         Pure business rules: pricing/VAT/rounding, lifecycle, errors (no I/O)
  modules/
    orders/       Quote, create, pay, expiry, queries, routes
    refunds/      Refund request + async processing
    notifications/ Email outbox: enqueue, deliver, retry, templates
    products/     Read-only catalogue (+ dev-only demo endpoint)
  queue/          pg-boss queue definitions and transactional enqueue
  simulators/     Fake email provider and payment provider (behind interfaces)
  db/             Schema types, migrations, seed data
server/test       unit/ (pure logic) · integration/ (real Postgres) · worker test
web/src           pages/, components/, api client, cart
```
