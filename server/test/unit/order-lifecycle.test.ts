import { describe, expect, it } from 'vitest';
import { availableActions } from '../../src/domain/order-lifecycle.js';

const now = new Date('2026-01-01T12:00:00Z');
const future = new Date('2026-01-01T12:05:00Z');
const past = new Date('2026-01-01T11:59:59Z');

describe('availableActions', () => {
  it('allows paying a pending order only before its deadline', () => {
    expect(availableActions({ paymentStatus: 'pending', expiresAt: future }, now)).toEqual(['pay']);
    expect(availableActions({ paymentStatus: 'pending', expiresAt: past }, now)).toEqual([]);
  });

  it('allows refunding only a paid order', () => {
    expect(availableActions({ paymentStatus: 'paid', expiresAt: past }, now)).toEqual(['refund']);
  });

  it.each(['expired', 'refund_pending', 'refunded'] as const)('offers no actions when %s', (paymentStatus) => {
    expect(availableActions({ paymentStatus, expiresAt: future }, now)).toEqual([]);
  });
});
