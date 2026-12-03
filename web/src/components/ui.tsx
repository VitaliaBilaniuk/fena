import { useEffect, useState, type ReactNode } from 'react';
import { ApiError } from '../api/client';
import type { Currency, OrderStatus, PaymentStatus, Totals } from '../api/types';
import { PAYMENT_STATUS_LABEL, countdown, money } from '../lib/format';

const PAYMENT_TONE: Record<PaymentStatus, string> = {
  pending: 'warn',
  paid: 'ok',
  expired: 'muted',
  refund_pending: 'info',
  refunded: 'info',
};
const ORDER_TONE: Record<OrderStatus, string> = { pending: 'warn', confirmed: 'ok', cancelled: 'muted' };

export function PaymentBadge({ status }: { status: PaymentStatus }) {
  return <span className={`badge badge-${PAYMENT_TONE[status]}`}>{PAYMENT_STATUS_LABEL[status]}</span>;
}

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`badge badge-${ORDER_TONE[status]}`}>Order {status}</span>;
}

export function Badge({ tone, children }: { tone: string; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function ErrorBanner({ error, title }: { error: unknown; title?: string }) {
  if (!error) return null;
  const message = error instanceof ApiError || error instanceof Error ? error.message : 'Something went wrong.';
  return (
    <div className="alert alert-error" role="alert">
      {title && <strong>{title} </strong>}
      {message}
    </div>
  );
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <p className="muted" role="status">
      {label}
    </p>
  );
}

export function TotalsTable({
  totals,
  currency,
  vatRatePercent,
  couponLabel,
}: {
  totals: Totals;
  currency: Currency;
  vatRatePercent: number;
  couponLabel?: string | null;
}) {
  return (
    <dl className="totals">
      <dt>Subtotal (ex VAT)</dt>
      <dd>{money(totals.subtotalMinor, currency)}</dd>
      {totals.discountMinor > 0 && (
        <>
          <dt>Discount{couponLabel ? ` (${couponLabel})` : ''}</dt>
          <dd className="discount">−{money(totals.discountMinor, currency)}</dd>
        </>
      )}
      <dt>VAT {vatRatePercent}%</dt>
      <dd>{money(totals.vatMinor, currency)}</dd>
      <dt className="grand">Total payable</dt>
      <dd className="grand">{money(totals.totalMinor, currency)}</dd>
    </dl>
  );
}

/** Ticks once a second. `offsetMs` corrects for the browser's clock differing from the server's. */
export function Countdown({ until, offsetMs }: { until: string; offsetMs: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const remaining = Date.parse(until) - (now + offsetMs);
  if (remaining <= 0) return <span>Payment window closed — finalising…</span>;
  return (
    <span>
      Pay within <strong className="mono">{countdown(remaining)}</strong> or the order expires.
    </span>
  );
}
