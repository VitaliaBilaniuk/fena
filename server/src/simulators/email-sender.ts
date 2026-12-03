import type { Logger } from 'pino';

export interface OutgoingEmail {
  /** Passed to the provider so a retried send of the same notification isn't delivered twice. */
  idempotencyKey: string;
  to: string;
  subject: string;
  body: string;
}

/** Port for an email provider (SES, Postmark, SendGrid, ...). */
export interface EmailSender {
  send(email: OutgoingEmail): Promise<void>;
}

export class TransientProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransientProviderError';
  }
}

/**
 * Local stand-in for an email provider. Fails randomly with `failureRate` to demonstrate the
 * retry/backoff path; "delivered" emails are logged and visible on the order page.
 */
export class SimulatedEmailSender implements EmailSender {
  constructor(
    private readonly failureRate: number,
    private readonly logger: Logger,
    private readonly random: () => number = Math.random,
  ) {}

  async send(email: OutgoingEmail): Promise<void> {
    await new Promise((r) => setTimeout(r, 100));
    if (this.random() < this.failureRate) {
      throw new TransientProviderError('Simulated email provider error: 503 Service Unavailable');
    }
    this.logger.info({ to: email.to, subject: email.subject, idempotencyKey: email.idempotencyKey }, 'email delivered (simulated)');
  }
}
