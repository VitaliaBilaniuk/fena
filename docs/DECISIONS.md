# Technical decisions, assumptions and limitations

## Key technical decisions

**1. PostgreSQL is both the database and the job queue (pg-boss).**
The hard requirements are about reliability: expiry has to happen without the browser, emails must not delay payments, and notifications must survive failures. The classic failure is "DB committed, but the message to the queue was lost" (or the reverse). With pg-boss, the job row is inserted **in the same transaction** as the business change, so an order always has its expiry job and a paid order always has its email job. It's a transactional outbox without a separate relay process. pg-boss also provides delayed jobs, retries with exponential backoff, dead-letter queues, cron, and safe multi-instance consumption (`SKIP LOCKED`). That covers every infrastructure need here with one component to run.
*Trade-off:* throughput is bounded by Postgres. That's fine for an order workload. The upgrade path, if needed, is SQS/RabbitMQ plus an outbox relay, and the handlers wouldn't change.

**2. Separate API and worker processes from one codebase.** They have different workloads (latency-sensitive HTTP vs slow, retryable I/O), so they scale and fail independently. The API never calls third parties during a request. Both are stateless, and all coordination goes through Postgres.

**3. Correctness under concurrency is enforced in the database.**
- Creating an order locks the product rows (`SELECT … FOR UPDATE`, in id order to avoid deadlocks) and the coupon row, so the last unit or a single-use coupon can't be sold twice.
- Every state transition happens under a lock on the order row and re-checks the current status. Paying and expiring the same order can't both succeed.
- The DB clock (`now()`) decides deadlines, so all instances agree on what "10 minutes" means.

These cases are covered by concurrent integration tests.

**4. Expiry uses two triggers.** A delayed job per order fires at exactly `expires_at`, and a cron sweep every minute catches anything missed (worker downtime, a lost job). The payment endpoint also refuses payment after `expires_at`, so even a lagging worker never allows a late payment. Expiry is idempotent.

**5. Idempotency at every retry boundary.** An `Idempotency-Key` on order creation (the same key with a different body is rejected) and on payment attempts. The notification id is the email provider's idempotency key, and the refund id is the payment provider's. Worker handlers skip work that is already done. Delivery is at-least-once everywhere, and handlers make that safe.

**6. Money is integer minor units; pricing is a pure function.** Discount and VAT are computed per line with exact integer arithmetic (BigInt half-up rounding, no floats), and totals are the sum of the lines. Orders snapshot unit prices, the VAT rate and the coupon, so later catalogue changes never alter an existing order. The browser only displays prices calculated by the server (`/orders/quote` uses the same code path as order creation).

**7. Separate order status and payment status.** `status` (pending/confirmed/cancelled) is the fulfilment view, and `paymentStatus` (pending/paid/expired/refund_pending/refunded) is the money view, as the requirements ask. The server returns `availableActions`, so the UI never re-implements state rules.

**8. Stack choices.** **Fastify** for schema validation with Zod, speed and built-in structured logging. **Kysely** for type-safe SQL that keeps explicit control over locks and transactions, which ORMs tend to hide. **Zod** validates requests at the edge. **TanStack Query** handles caching, polling while background work settles, and mutations. **Vitest** runs tests against a real Postgres, because the risky logic (locks, transactions, constraints) can't be meaningfully mocked.

## Business assumptions

| Area | Assumption |
|---|---|
| Initial data | No data file came with the brief, so I generated a seed set in the given structures (`server/src/db/seed-data.ts`), chosen to exercise the edge cases: a missing currency price, 1 unit of stock, a backorderable product, an expired coupon, category coupons, and a GB customer paying in EUR. Coupons are stored in their own table so they can be reserved and redeemed under row locks. |
| Customer | Identified by email, case-insensitively and with whitespace trimmed. Unknown email → order rejected (`422 CUSTOMER_NOT_FOUND`). |
| Currency | The order is charged in the customer's `orderCurrency`. A product without a price in that currency can't be ordered by that customer. Currency and delivery country are independent (a GB customer may pay in EUR). |
| VAT | Standard rate of the **delivery country**: GB 20%, IE 23%. Applied to the price **after** discount. Rounded per line, half-up. |
| Coupons | Belong to one customer (another customer's code → "not found"). Codes are case-insensitive. One coupon per order. `category = null` applies to all items; otherwise only matching items are discounted, and the coupon is rejected if no item matches. **Single-use**: reserved while the order is pending, consumed on payment, released if the order expires. |
| Stock | Reserved when the order is created and released when it expires. If `allowSellingWhenOutOfStock`, the shortfall is backordered (stock never goes negative; the backordered quantity is shown). Otherwise insufficient stock → `409`. Not restocked on refund (returns handling is a separate process). |
| Payment | A failed attempt leaves the order payable until it expires. The 10-minute window starts at creation and is configurable. |
| Counters | `completedOrdersCount` increments on successful payment, and `abandonedOrdersCount` when an order expires. A refund doesn't change them (the order was completed). |
| Refunds | Full refunds only, for `paid` orders. Processed asynchronously and retried. A refund that keeps failing is flagged for support. A confirmation email is sent on success. |
| Limits | 1–100 units per line, at most 50 lines per order. Duplicate lines are merged. |

## Known limitations

- **No authentication.** Anyone who knows an email can order as that customer or list their orders, and the quote endpoint reveals whether an email has an account. Auth is out of scope. In production, orders would be tied to the authenticated customer.
- **Payments are simulated** via an API call rather than a provider webhook, and there's no 3-D Secure or partial-capture logic.
- **Email delivery is at-least-once.** A crash after the provider accepted an email but before it was marked sent causes a resend. The idempotency key mitigates this only where the provider supports one.
- **Refund failures that exhaust retries** need manual handling. There's no back-office UI beyond the order timeline.
- **The order list is cursor-paginated but not tuned** for very large datasets. Filtering by email uses a `lower(email)` scan; a functional index would come with real volumes.
- **VAT rates are hard-coded constants**, with no effective-date history. Tax-inclusive pricing, zero-rated goods and cross-border rules (e.g. OSS) are not modelled.
- **Coupons are permanently single-use.** Multi-use coupons, usage limits and validity dates aren't modelled because the provided structure has no fields for them.
- **The frontend cart lives in localStorage** and isn't synced across devices.
