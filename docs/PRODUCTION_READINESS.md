# Production readiness

What I'd add or change before running this for real customers, roughly in priority order.

**Must have**
1. **Authentication & authorisation.** Customer login (orders scoped to the signed-in customer), plus admin roles for order management. Remove the dev-only `/api/demo/*` endpoint. The config already refuses to start in production with it enabled.
2. **Real payment integration.** Payment intents or hosted checkout. A signed webhook endpoint drives `pending → paid`, deduplicated by provider event id and verified by signature. Handle 3DS and asynchronous payment methods. Reconcile against the provider daily.
3. **Real email provider.** SES or Postmark with a verified domain (SPF/DKIM/DMARC), HTML templates, and bounce and complaint handling.
4. **Infrastructure as code.** Containerise `api`, `worker` and `web`, with managed Postgres (HA, automated backups, PITR, encryption at rest) and connection pooling (PgBouncer/RDS Proxy). Load balancer with TLS, a CDN for the SPA, and secrets in a secret manager.
5. **CI/CD.** Lint, typecheck and tests on every PR, image builds, and migrations run as a one-off release step (`db:migrate`) before rolling out new instances. Use backward-compatible (expand/contract) migrations so old and new versions can run side by side.
6. **Observability.** Ship JSON logs centrally, with correlation ids across API → job → worker. Metrics: request rate, latency and errors; queue depth and age per queue; job failures and dead-letter counts; expiry lag (now − expires_at of still-pending orders); email and refund success rates. Alerts on dead letters, rising queue age, and a sweeper that keeps finding missed orders.
7. **Security hardening.** Rate limiting (especially on quote and order creation, against email enumeration and stock-holding abuse), strict CORS, security headers, dependency scanning, and least-privilege DB users.

**Should have**
- Runbooks for dead-lettered refunds and emails (re-drive tooling exists in pg-boss), plus an admin view.
- A data retention policy for job tables and order events, and GDPR handling for customer emails stored on orders.
- Load testing of checkout under contention (hot products), and a per-customer limit on concurrent pending orders, so nobody can lock up stock with many unpaid orders.
- VAT rates in configuration with effective dates, and a review by finance/tax.
- Read replica for order lists and reporting. Partitioning `order_events` once volumes grow.
- End-to-end browser tests (Playwright) in CI for the main purchase flow.

**When scale demands it**
- Move high-volume queues to a dedicated broker (SQS/RabbitMQ) using an outbox relay. Handlers and interfaces stay as they are.
- Split workers per queue so the email backlog can't starve refunds or expiry, and autoscale on queue depth.
