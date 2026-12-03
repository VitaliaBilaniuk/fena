import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useParams, Link } from 'react-router-dom';
import { api } from '../api/client';
import type { OrderDetails } from '../api/types';
import { Badge, Countdown, ErrorBanner, OrderStatusBadge, PaymentBadge, Spinner, TotalsTable } from '../components/ui';
import { dateTime, money, time } from '../lib/format';

/** Something is still happening in the background, so keep polling. */
function isSettling(o: OrderDetails): boolean {
  return (
    o.paymentStatus === 'pending' ||
    o.paymentStatus === 'refund_pending' ||
    o.notifications.some((n) => n.status === 'pending')
  );
}

export function OrderPage() {
  const { orderId = '' } = useParams();
  const location = useLocation();
  const queryClient = useQueryClient();

  const order = useQuery({
    queryKey: ['order', orderId],
    queryFn: () => api.order(orderId),
    refetchInterval: (q) => (q.state.data && isSettling(q.state.data) ? 2_000 : false),
  });

  const onDone = (data: OrderDetails) => {
    queryClient.setQueryData(['order', orderId], data);
    void queryClient.invalidateQueries({ queryKey: ['orders'] });
  };
  const payment = useMutation({ mutationFn: (outcome: 'success' | 'failure') => api.pay(orderId, outcome), onSuccess: onDone });
  const refund = useMutation({ mutationFn: () => api.refund(orderId), onSuccess: onDone });
  const resend = useMutation({ mutationFn: (notificationId: string) => api.retryNotification(orderId, notificationId), onSuccess: onDone });

  if (order.isPending) return <Spinner />;
  if (order.error) return <ErrorBanner error={order.error} title="Couldn't load this order." />;
  const o = order.data;
  const busy = payment.isPending || refund.isPending;
  // Server time vs browser time, so the countdown is right even if the device clock is off.
  const clockOffsetMs = Date.parse(o.serverTime) - order.dataUpdatedAt;

  return (
    <section className="stack">
      <Link to="/orders" className="small">
        ← All orders
      </Link>
      <div className="page-head">
        <h1>Order {o.reference}</h1>
        <div className="badges">
          <OrderStatusBadge status={o.status} />
          <PaymentBadge status={o.paymentStatus} />
        </div>
      </div>
      {(location.state as { justPlaced?: boolean } | null)?.justPlaced && o.paymentStatus === 'pending' && (
        <div className="alert alert-info">Order placed. Complete payment to confirm it.</div>
      )}

      {/* Actions */}
      {(o.availableActions.length > 0 || o.paymentStatus === 'pending') && (
        <div className="card stack actions">
          {o.paymentStatus === 'pending' && <Countdown until={o.expiresAt} offsetMs={clockOffsetMs} />}
          {o.availableActions.includes('pay') && (
            <>
              <p className="muted small">No real payment is taken. Choose the outcome the payment provider should return:</p>
              <div className="button-row">
                <button className="btn btn-primary" disabled={busy} onClick={() => payment.mutate('success')}>
                  Pay {money(o.totals.totalMinor, o.currency)} (success)
                </button>
                <button className="btn btn-danger-outline" disabled={busy} onClick={() => payment.mutate('failure')}>
                  Simulate declined card
                </button>
              </div>
            </>
          )}
          {o.availableActions.includes('refund') && (
            <div className="button-row">
              <button
                className="btn"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(`Refund the full ${money(o.totals.totalMinor, o.currency)} for ${o.reference}?`)) refund.mutate();
                }}
              >
                Request full refund
              </button>
            </div>
          )}
          <ErrorBanner error={payment.error ?? refund.error} />
        </div>
      )}
      {o.paymentStatus === 'refund_pending' && <div className="alert alert-info">Refund is being processed by the payment provider…</div>}
      {o.paymentStatus === 'expired' && (
        <div className="alert">This order expired because it wasn't paid within 10 minutes. Reserved stock was released.</div>
      )}

      <div className="detail-grid">
        <div className="card">
          <h2>Items</h2>
          <table className="lines">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Qty</th>
                <th className="num hide-sm">Unit (ex VAT)</th>
                <th className="num hide-sm">Discount</th>
                <th className="num hide-sm">VAT</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {o.items.map((i) => (
                <tr key={i.productId}>
                  <td>
                    {i.name}
                    {i.backorderedQuantity > 0 && (
                      <div>
                        <Badge tone="info">{i.backorderedQuantity} on backorder</Badge>
                      </div>
                    )}
                  </td>
                  <td className="num">{i.quantity}</td>
                  <td className="num hide-sm">{money(i.unitPriceMinor, o.currency)}</td>
                  <td className="num hide-sm">{i.discountMinor ? `−${money(i.discountMinor, o.currency)}` : '—'}</td>
                  <td className="num hide-sm">{money(i.vatMinor, o.currency)}</td>
                  <td className="num">{money(i.totalMinor, o.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <TotalsTable
            totals={o.totals}
            currency={o.currency}
            vatRatePercent={o.vatRatePercent}
            couponLabel={o.coupon ? `${o.coupon.code}, ${o.coupon.discountPercentage}%${o.coupon.category ? ` on ${o.coupon.category}` : ''}` : null}
          />
        </div>

        <div className="stack">
          <div className="card">
            <h2>Details</h2>
            <dl className="kv">
              <dt>Customer</dt>
              <dd>
                {o.customer.name}
                <div className="muted small">{o.customer.email}</div>
              </dd>
              <dt>Delivery country</dt>
              <dd>{o.deliveryCountry === 'GB' ? 'United Kingdom' : 'Ireland'}</dd>
              <dt>Placed</dt>
              <dd>{dateTime(o.createdAt)}</dd>
              {o.paidAt && (
                <>
                  <dt>Paid</dt>
                  <dd>{dateTime(o.paidAt)}</dd>
                </>
              )}
              {o.refund && (
                <>
                  <dt>Refund</dt>
                  <dd>
                    {money(o.refund.amountMinor, o.currency)} · {o.refund.status}
                    {o.refund.providerReference && <div className="muted small mono">{o.refund.providerReference}</div>}
                    {o.refund.status === 'pending' && o.refund.lastError && (
                      <div className="muted small">Retrying (attempt {o.refund.attempts}): {o.refund.lastError}</div>
                    )}
                  </dd>
                </>
              )}
            </dl>
          </div>

          {o.notifications.length > 0 && (
            <div className="card">
              <h2>Emails</h2>
              <ul className="plain stack">
                {o.notifications.map((n) => (
                  <li key={n.id}>
                    <div className="row-between">
                      <strong className="small">{n.subject}</strong>
                      <Badge tone={n.status === 'sent' ? 'ok' : n.status === 'failed' ? 'error' : 'warn'}>
                        {n.status === 'pending' && n.attempts > 0 ? `retrying (${n.attempts})` : n.status}
                      </Badge>
                    </div>
                    {n.lastError && n.status !== 'sent' && <div className="muted small">Last error: {n.lastError}</div>}
                    {n.canRetry && (
                      <button className="btn-link" disabled={resend.isPending} onClick={() => resend.mutate(n.id)}>
                        Re-send email
                      </button>
                    )}
                    <details>
                      <summary className="small">View email</summary>
                      <pre className="email-body">{n.body}</pre>
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="card">
            <h2>Timeline</h2>
            <ol className="timeline">
              {o.events.map((e, idx) => (
                <li key={idx}>
                  <span className="muted small mono">{time(e.createdAt)}</span>
                  <span>{e.message}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>
    </section>
  );
}
