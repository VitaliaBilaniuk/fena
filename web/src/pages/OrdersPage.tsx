import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import type { PaymentStatus } from '../api/types';
import { ErrorBanner, OrderStatusBadge, PaymentBadge, Spinner } from '../components/ui';
import { PAYMENT_STATUS_LABEL, dateTime, money } from '../lib/format';

/** Order management list. Filters live in the URL so a filtered view can be shared/bookmarked. */
export function OrdersPage() {
  const [params, setParams] = useSearchParams();
  const email = params.get('email') ?? '';
  const paymentStatus = (params.get('status') ?? '') as PaymentStatus | '';
  const [emailInput, setEmailInput] = useState(email);
  useEffect(() => setEmailInput(email), [email]);

  const orders = useInfiniteQuery({
    queryKey: ['orders', { email, paymentStatus }],
    queryFn: ({ pageParam }) => api.listOrders({ email, paymentStatus, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // Keep statuses fresh (expiry/refunds happen in the background).
    refetchInterval: 5_000,
  });

  const update = (next: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) v ? p.set(k, v) : p.delete(k);
    setParams(p, { replace: true });
  };

  const rows = orders.data?.pages.flatMap((p) => p.orders) ?? [];

  return (
    <section>
      <h1>Orders</h1>
      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault();
          update({ email: emailInput.trim() });
        }}
      >
        <label className="field">
          <span>Customer email</span>
          <input type="search" value={emailInput} onChange={(e) => setEmailInput(e.target.value)} placeholder="All customers" />
        </label>
        <label className="field">
          <span>Payment status</span>
          <select value={paymentStatus} onChange={(e) => update({ status: e.target.value })}>
            <option value="">All</option>
            {Object.entries(PAYMENT_STATUS_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button className="btn" type="submit">
          Apply
        </button>
      </form>

      {orders.isPending && <Spinner />}
      <ErrorBanner error={orders.error} title="Couldn't load orders." />
      {orders.isSuccess && rows.length === 0 && (
        <p className="muted">
          No orders yet. <Link to="/">Start shopping</Link>
        </p>
      )}

      <ul className="order-list">
        {rows.map((o) => (
          <li key={o.id}>
            <Link to={`/orders/${o.id}`} className="card order-row">
              <div>
                <strong>{o.reference}</strong>
                <div className="muted small">
                  {o.customerName} · {o.customerEmail}
                </div>
                <div className="muted small">{dateTime(o.createdAt)}</div>
              </div>
              <div className="order-row-right">
                <strong>{money(o.totalMinor, o.currency)}</strong>
                <span className="muted small">
                  {o.itemCount} {o.itemCount === 1 ? 'item' : 'items'}
                </span>
                <div className="badges">
                  <OrderStatusBadge status={o.status} />
                  <PaymentBadge status={o.paymentStatus} />
                </div>
              </div>
            </Link>
          </li>
        ))}
      </ul>

      {orders.hasNextPage && (
        <button className="btn" type="button" disabled={orders.isFetchingNextPage} onClick={() => orders.fetchNextPage()}>
          {orders.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}
