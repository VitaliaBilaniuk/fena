# AI-assisted development

I used **Claude Code** (an agentic coding assistant running in my terminal) throughout: requirements analysis, research, implementation, testing and review. I made the product and architecture decisions, reviewed the output, and verified behaviour by running the system. Below is how it was used at each stage, with representative excerpts.

## 1. Analysing requirements and planning

I gave the assistant the full assessment PDF and asked it to read it carefully before writing any code. Instead of starting to code, it raised the decisions that were genuinely open:

> **AI:** The PDF says customers and products are "provided as initial data", but there's no data file in Downloads. Did Fena send you a JSON/CSV of customers and products separately?
> **Me:** No, generate it.

> **AI:** Which infrastructure approach for background work (10-min expiry, confirmation emails with retries, refunds)?
> – *Postgres + pg-boss:* one infra component; jobs are queued in the same DB transaction as the order change (transactional outbox for free) …
> – *Postgres + Redis/BullMQ:* … needs an outbox table to avoid losing jobs if Redis is down after the DB commit.
> **Me:** Postgres + pg-boss.

It then turned the data structures into explicit business rules for me to review before implementation. For example: the order currency comes from the customer's `orderCurrency`, and a missing price means the product can't be ordered; VAT follows `deliveryCountry` and applies after the discount; stock is reserved at creation and released on expiry; coupons are single-use and reserved while an order is pending. These became the assumptions table in [DECISIONS.md](DECISIONS.md).

## 2. Research and exploring technical options

- **Toolchain:** it checked the `engines` field of the current pg-boss, Kysely and Vitest releases, found they need Node ≥ 22, and noted that Node 20 reached end-of-life in April 2026. We moved the project to Node 24 LTS (`.nvmrc`) instead of pinning old library versions.
- **Verifying the core mechanism before relying on it:** the whole design depends on inserting a job inside my own DB transaction. Rather than trusting memory, the assistant read pg-boss v12's type definitions to confirm that `send()` accepts a per-call `db` option. It found a built-in `fromKysely` adapter, which replaced the adapter it had just written by hand.

## 3. Implementation

The assistant wrote most of the code in reviewable milestones (backend → tests → frontend → docs), each one committed separately. After writing a piece it ran it before moving on. For example, it started the API and worker with a 20-second payment window and exercised every flow with `curl`: quote, create, an idempotent replay, the last unit of stock, a coupon already in use, a failed then successful payment, expiry, payment after expiry, and a refund.

## 4. Reviewing, validating and improving

Several issues were found and fixed this way, some by the assistant reviewing its own code and some by tests:

- **Self-review: pagination bug.** Right after writing the order list query, it flagged that Postgres timestamps have microsecond precision while JS `Date` has milliseconds, so a cursor built from a `Date` could skip or duplicate rows. Fixed by keeping the cursor as the exact DB value and using a row comparison `(created_at, id) < (…)`.
- **Self-review: simpler locking.** It removed `SKIP LOCKED` from the expiry check. Waiting on the lock is deterministic, because Postgres re-evaluates the `WHERE` against the committed row, so an order paid a moment earlier is simply not selected. That is easier to reason about and to explain.
- **Caught by tests:** a pasted email with surrounding spaces was rejected before the service could trim it (fixed in the Zod schema). Re-running `db:migrate` crashed on dead-letter queues with no options (`updateQueue` with an empty object), which would have broken every second deploy.
- **Flakiness check:** the suite includes deliberate race tests (five concurrent checkouts for the last unit, payment vs expiry, duplicate submissions), so it ran the suite three extra times to confirm they're stable.
- **Restart resilience, proven:** after a simulated email failure it killed the worker, confirmed the job was persisted in `retry` state in Postgres, restarted the worker, and watched the email get delivered 3 seconds later.
- **UI at real device sizes:** it drove the full purchase flow in headless Chrome at 390 px and 1280 px, checked for horizontal overflow and console errors, looked at the screenshots, and fixed the layout issues it found (button sizing, spacing, a missing favicon causing a 404).

## 5. How I kept ownership

- I made the open decisions (seed data, infrastructure approach, scope and timeline). The assistant proposed options with trade-offs; it didn't choose for me.
- Every architectural choice is written down with its trade-off ([DECISIONS.md](DECISIONS.md)), so it can be challenged and defended. Known limitations are stated rather than hidden.
- Verification relied on evidence (tests against a real database, end-to-end runs, screenshots) rather than on the assistant saying something worked.
