# Production readiness

What I'd add before real customers use it, in priority order.

**Must have**
1. **Authentication and authorisation.** Customers see only their own orders, with admin roles for order management. Remove the dev-only `/api/demo/*` endpoint; the config already refuses to start in production with it enabled.
2. **Real payments.** Payment intents or hosted checkout. A signed, deduplicated webhook drives `pending → paid`. If a payment succeeds after the order expired, refund it automatically. Reconcile with the provider daily.
3. **Real email.** SES or Postmark with a verified domain (SPF/DKIM/DMARC), HTML templates, and bounce handling.
4. **Infrastructure.**
   - Containerised `api`, `worker` and `web`.
   - Managed Postgres with HA, backups and point-in-time recovery, plus connection pooling.
   - TLS at the load balancer, a CDN for the frontend, and secrets in a secret manager.
5. **CI/CD.**
   - Typecheck and tests on every PR.
   - Run migrations as a release step before rollout.
   - Keep migrations backward-compatible (expand/contract) so old and new versions can run side by side.
6. **Observability.**
   - Centralised logs with correlation ids from the API through to the worker.
   - Metrics: error rate, latency, queue depth and age, dead letters, expiry lag.
   - Alerts on dead letters and on growing queues.
7. **Security.**
   - Rate limiting on quote and order creation, against email enumeration and stock hoarding.
   - Strict CORS and security headers.
   - Dependency scanning and least-privilege database users.

**Should have**
- An admin view and runbooks for dead-lettered emails and refunds.
- A retention policy for job and event tables, and GDPR handling of customer emails.
- Load tests on hot products, and a limit on pending orders per customer.
- VAT rates in configuration with effective dates.
- Playwright end-to-end tests in CI.

**When scale demands it**
- Split workers per queue and autoscale them on queue depth.
- Use a read replica for order lists.
- Move high-volume queues to SQS/RabbitMQ with an outbox relay.
