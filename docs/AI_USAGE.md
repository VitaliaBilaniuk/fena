# AI-assisted development

I used **Claude Code** (an agentic coding assistant in the terminal) as an implementation partner. I owned the requirements, architecture decisions and final review. The assistant drafted code, tests and docs, researched library APIs, and produced evidence (test runs, logs, screenshots) for me to check.

## How I worked with it

*Prompts are lightly edited for readability; the substance is unchanged.*

**1. Requirements first, no code yet.**
> "Here is the full assessment. Read it very carefully and cover every requirement. Before writing code, list anything that's ambiguous or that needs a decision from me."

It came back with the open questions, and I made the calls:
- **Data:** generate a seed set covering the edge cases (a missing EUR price, 1 unit of stock, a backorderable product, an expired coupon, a GB customer paying in EUR).
- **Infrastructure:** I chose **Postgres + pg-boss** over Redis/BullMQ. A job is inserted in the same transaction as the order change, so an expiry or email can't get lost between "DB committed" and "queued".
- **Business rules:** currency from the customer, VAT on the post-discount price, stock and coupon reserved while the order is pending. These are recorded in [DECISIONS.md](DECISIONS.md).

**2. Verify the core assumption before building on it.**
> "The design depends on enqueueing a pg-boss job inside my own Kysely transaction. Confirm this in the v12 type definitions, not from memory."

This turned up the built-in `fromKysely` adapter. The same check on the libraries' Node requirements led me to move the project to Node 24 LTS.

**3. Build in milestones, run every piece.**
> "Implement the backend first. After each flow, start the API and worker with a 20-second payment window and exercise it with curl: replay, last unit of stock, coupon in use, failed then successful payment, expiry, payment after expiry, refund."

**4. Make it prove the hard parts.**
> "Write integration tests against a real Postgres for the races: five concurrent checkouts for the last unit, payment vs expiry, duplicate submissions. Run the suite several times to show they're stable."

> "Kill the worker while an email is in retry, show me the job in Postgres, restart it, and show me the email gets delivered."

**5. Review it myself.**
> "Walk me through the code module by module."

> "What happens if a customer pays at 9:59.9 and expiry fires at 10:00.0? If the email provider is down for 30 minutes? Why lock products in id order?"

The second question exposed a real gap. The code claimed about an hour of email retries, but pg-boss's backoff formula gave only ~41–51 minutes. I had the limit raised to 12 retries (~61–71 minutes) and the comment corrected.

## What review and tests caught

- **Pagination.** The cursor lost Postgres's microsecond precision when it went through a JS `Date`, which could skip or repeat rows. It now keeps the exact DB value.
- **Input.** A pasted email with spaces around it was rejected before trimming.
- **Deploys.** Re-running migrations crashed on dead-letter queues, which would have broken every second deploy.
- **UI.** Layout issues showed up at a 390 px phone width in headless Chrome.

## Ownership

Every open decision was mine, and each one is written down with its trade-off. I accepted evidence, not assertions, and when the assistant's own numbers were wrong, the evidence is what showed it.
