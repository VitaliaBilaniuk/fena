# Decisions, assumptions and limitations

## Key technical decisions

**1. Postgres is both the database and the job queue (pg-boss).** The hard requirements are about reliability: expiry without the browser, emails that never delay a payment, and no lost notifications. The usual failure is "the DB committed but the queue message was lost". pg-boss inserts the job **in the same transaction** as the business change, which gives a transactional outbox with no relay process. It also provides delayed jobs, retries with backoff, dead-letter queues, cron and safe multi-instance consumption.
*Trade-off:* throughput is bounded by Postgres, which is fine for orders. If that changes, move to SQS/RabbitMQ with an outbox relay; the handlers stay as they are.

**2. Separate API and worker processes, one codebase.** HTTP is latency-sensitive; emails, refunds and expiry are slow and retryable. Separating them lets each scale and fail on its own. The API never calls a third party during a request.

**3. Concurrency is enforced in the database.**
- Creating an order locks products (`FOR UPDATE`, in id order to avoid deadlocks) and the coupon, so neither the last unit nor a single-use coupon can be sold twice.
- Every status change locks the order row and re-checks its status, so paying and expiring the same order can't both succeed.
- The database clock (`now()`) decides deadlines, so all instances agree on when an order expires.

All of these are covered by concurrent integration tests.

**4. Expiry has three safeguards.**
- A delayed job runs at `expires_at`.
- A sweep every minute catches anything missed.
- The payment endpoint itself rejects payments after `expires_at`.

Expiry is idempotent, so running it twice changes nothing.

**5. Idempotency at every retry boundary.**
- An `Idempotency-Key` on order creation and on payments. Reusing a key with a different body is rejected.
- The notification id and the refund id are passed to the providers as their idempotency keys.

Delivery is at-least-once, and the handlers are safe to repeat.

**6. Money and prices.**
- Money is stored in integer minor units.
- Pricing is a pure function: discount, then VAT, per line, with exact half-up rounding. Totals are the sum of the lines.
- Orders snapshot prices, the VAT rate and the coupon, so later catalogue changes don't affect existing orders.
- The UI only shows prices calculated by the server.

**7. Order status and payment status are separate.** `status` is pending / confirmed / cancelled, and `paymentStatus` is pending / paid / expired / refund_pending / refunded. The server also returns `availableActions`, so the UI doesn't duplicate the state rules.

**8. Stack.**
- **Fastify + Zod:** schema validation and structured logging.
- **Kysely:** type-safe SQL with explicit control of locks and transactions.
- **TanStack Query:** polling while background work completes.
- **Vitest against a real Postgres:** locks and transactions can't be meaningfully mocked.

## Business assumptions

| Area | Assumption |
|---|---|
| Initial data | None came with the brief, so I generated a seed set in the given structures (`server/src/db/seed-data.ts`). It deliberately covers edge cases: a missing currency price, 1 unit of stock, a backorderable product, an expired coupon, category coupons, and a GB customer paying in EUR. Coupons live in their own table so they can be locked. |
| Customer | Identified by email, case-insensitively and with whitespace trimmed. An unknown email gets `422 CUSTOMER_NOT_FOUND`. |
| Currency | The order is charged in the customer's `orderCurrency`, independent of the delivery country. A product without a price in that currency can't be ordered by that customer. |
| VAT | Standard rate of the delivery country (GB 20%, IE 23%), applied after the discount and rounded per line, half-up. |
| Coupons | Belong to one customer, are case-insensitive, and only one applies per order. `category: null` applies to every item; otherwise only matching items are discounted, and the coupon is rejected if nothing matches. Single-use: held while the order is pending, used on payment, released on expiry. |
| Stock | Reserved at creation and released on expiry. If `allowSellingWhenOutOfStock` is set, the shortfall is backordered; otherwise the order gets a `409`. Refunds don't restock (returns are a separate process). |
| Payment | A failed attempt leaves the order payable until it expires. The 10-minute window starts at creation. |
| Counters | `completedOrdersCount` goes up on payment and `abandonedOrdersCount` on expiry. A refund doesn't change them. |
| Refunds | Full refunds only, for paid orders. Processed asynchronously with retries. A refund that keeps failing is flagged. A confirmation email is sent on success. |
| Limits | 1–100 units per line and at most 50 lines; duplicate lines are merged. |

## Known limitations

- **No authentication.** Anyone who knows an email can order or list orders as that customer. This is out of scope here.
- **Payments are simulated** through an API call. In production a provider webhook would replace it, with 3-D Secure where required.
- **Emails are at-least-once.** A crash between the provider accepting an email and it being marked sent causes a resend.
- **Failed refunds** that exhaust their retries need manual handling, and there's no back-office UI for that.
- **VAT rates are hard-coded**, with no effective dates. Zero-rated goods and OSS rules aren't modelled.
- **Coupons are permanently single-use.** The given structure has no fields for usage limits or validity dates.
- **The cart lives in localStorage**, and the order list isn't tuned for very large volumes.
