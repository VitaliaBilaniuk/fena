import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, api } from '../api/client';
import type { OrderRequest } from '../api/types';
import { useCart } from '../cart/cart';
import { ErrorBanner, Spinner, TotalsTable } from '../components/ui';
import { DemoAccounts } from '../components/DemoAccounts';
import { money } from '../lib/format';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

export function CheckoutPage() {
  const cart = useCart();
  const navigate = useNavigate();
  const products = useQuery({ queryKey: ['products'], queryFn: api.products });
  const [email, setEmail] = useState('');
  const [couponCode, setCouponCode] = useState('');

  const request: OrderRequest = useMemo(
    () => ({ email: email.trim(), items: cart.lines, ...(couponCode.trim() ? { couponCode: couponCode.trim() } : {}) }),
    [email, couponCode, cart.lines],
  );
  const debouncedRequest = useDebounced(request, 400);
  const canQuote = EMAIL_RE.test(debouncedRequest.email) && debouncedRequest.items.length > 0;

  // Server-side price preview: the browser never calculates prices, VAT or discounts itself.
  const quote = useQuery({
    queryKey: ['quote', debouncedRequest],
    queryFn: () => api.quote(debouncedRequest),
    enabled: canQuote,
    retry: false,
    placeholderData: (prev) => prev,
  });

  // One idempotency key per distinct checkout request: a double-click or network retry of the
  // same order can't create two orders; changing the cart starts a new attempt.
  const requestKey = JSON.stringify(request);
  const [idempotency, setIdempotency] = useState({ forRequest: requestKey, key: crypto.randomUUID() });
  if (idempotency.forRequest !== requestKey) setIdempotency({ forRequest: requestKey, key: crypto.randomUUID() });

  const placeOrder = useMutation({
    mutationFn: () => api.createOrder(request, idempotency.key),
    onSuccess: (order) => {
      cart.clear();
      navigate(`/orders/${order.id}`, { state: { justPlaced: true } });
    },
  });

  if (cart.lines.length === 0) {
    return (
      <section>
        <h1>Checkout</h1>
        <p>
          Your cart is empty. <Link to="/">Browse products</Link>
        </p>
      </section>
    );
  }

  const productName = (id: string) => products.data?.find((p) => p.id === id)?.name ?? id;
  const quoteIsCurrent = quote.data && !quote.isPlaceholderData && JSON.stringify(debouncedRequest) === requestKey;
  const quoteError = quote.error instanceof ApiError ? quote.error : null;

  return (
    <section className="checkout">
      <h1>Checkout</h1>

      <div className="checkout-grid">
        <div className="stack">
          <div className="card">
            <h2>Cart</h2>
            <ul className="cart-lines">
              {cart.lines.map((line) => (
                <li key={line.productId}>
                  <span className="grow">{productName(line.productId)}</span>
                  <label className="qty">
                    <span className="sr-only">Quantity of {productName(line.productId)}</span>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      inputMode="numeric"
                      value={line.quantity}
                      onChange={(e) => cart.setQuantity(line.productId, Math.floor(Number(e.target.value) || 0))}
                    />
                  </label>
                  <button type="button" className="btn-link" onClick={() => cart.remove(line.productId)}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <form
            className="card stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (quoteIsCurrent) placeOrder.mutate();
            }}
          >
            <h2>Your details</h2>
            <label className="field">
              <span>Email address</span>
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
              <small className="muted">We use it to find your customer account.</small>
            </label>
            <label className="field">
              <span>Discount coupon (optional)</span>
              <input value={couponCode} onChange={(e) => setCouponCode(e.target.value)} placeholder="e.g. WELCOME10" autoCapitalize="characters" />
            </label>
            <DemoAccounts onPick={(e, c) => { setEmail(e); setCouponCode(c ?? ''); }} />
          </form>
        </div>

        <div className="card stack summary">
          <h2>Order summary</h2>
          {!canQuote && <p className="muted">Enter your email to see prices in your currency, including VAT.</p>}
          {canQuote && quote.isFetching && !quote.data && <Spinner label="Calculating…" />}
          {quoteError && (
            <div className="alert alert-error" role="alert">
              {quoteError.message}
            </div>
          )}
          {quote.data && !quoteError && (
            <>
              <p className="small muted">
                {quote.data.customer.name} · delivering to {quote.data.customer.deliveryCountry} · paying in {quote.data.currency}
              </p>
              <table className="lines">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="num">Qty</th>
                    <th className="num">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {quote.data.items.map((i) => (
                    <tr key={i.productId}>
                      <td>
                        {i.name}
                        <div className="muted small">
                          {money(i.unitPriceMinor, quote.data.currency)} each ex VAT
                          {i.discountMinor > 0 && <> · −{money(i.discountMinor, quote.data.currency)}</>}
                          {i.backorderedQuantity > 0 && <> · {i.backorderedQuantity} on backorder</>}
                        </div>
                      </td>
                      <td className="num">{i.quantity}</td>
                      <td className="num">{money(i.totalMinor, quote.data.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <TotalsTable
                totals={quote.data.totals}
                currency={quote.data.currency}
                vatRatePercent={quote.data.vatRatePercent}
                couponLabel={quote.data.coupon ? `${quote.data.coupon.code}, ${quote.data.coupon.discountPercentage}%` : null}
              />
            </>
          )}
          <ErrorBanner error={placeOrder.error} title="Order not placed." />
          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled={!quoteIsCurrent || !!quoteError || placeOrder.isPending}
            onClick={() => placeOrder.mutate()}
          >
            {placeOrder.isPending ? 'Placing order…' : 'Place order'}
          </button>
          <p className="muted small">You'll have 10 minutes to pay once the order is placed. Stock is held for you during that time.</p>
        </div>
      </div>
    </section>
  );
}
