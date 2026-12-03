import { randomUUID } from 'node:crypto';
import type { Currency } from '../domain/types.js';
import { TransientProviderError } from './email-sender.js';

export interface RefundRequest {
  /** Our refund id. Real PSPs (Stripe, Adyen, ...) accept an idempotency key so a retried call never refunds twice. */
  idempotencyKey: string;
  amountMinor: number;
  currency: Currency;
}

/** Port for a payment provider's refund API. */
export interface RefundProvider {
  refund(request: RefundRequest): Promise<{ providerReference: string }>;
}

/** Local stand-in: takes a while and sometimes fails transiently, like a real PSP. */
export class SimulatedRefundProvider implements RefundProvider {
  private readonly processed = new Map<string, string>();

  constructor(
    private readonly failureRate: number,
    private readonly delayMs: number,
    private readonly random: () => number = Math.random,
  ) {}

  async refund(request: RefundRequest): Promise<{ providerReference: string }> {
    await new Promise((r) => setTimeout(r, this.delayMs));
    const existing = this.processed.get(request.idempotencyKey);
    if (existing) return { providerReference: existing };
    if (this.random() < this.failureRate) {
      throw new TransientProviderError('Simulated payment provider error: 502 Bad Gateway');
    }
    const providerReference = `re_sim_${randomUUID().slice(0, 8)}`;
    this.processed.set(request.idempotencyKey, providerReference);
    return { providerReference };
  }
}
