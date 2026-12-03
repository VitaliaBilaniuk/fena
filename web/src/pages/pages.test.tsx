import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderDetails } from '../api/types';
import { CartProvider } from '../cart/cart';
import { CheckoutPage } from './CheckoutPage';
import { OrderPage } from './OrderPage';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';

function order(overrides: Partial<OrderDetails> = {}): OrderDetails {
  const now = new Date();
  return {
    id: ORDER_ID,
    reference: 'FEN-1001',
    status: 'pending',
    paymentStatus: 'pending',
    customer: { id: 'cus_001', name: 'Alice Smith', email: 'alice@example.com' },
    deliveryCountry: 'GB',
    currency: 'GBP',
    vatRatePercent: 20,
    coupon: null,
    items: [
      {
        productId: 'prd_008',
        name: 'Desk Lamp',
        category: null,
        unitPriceMinor: 2499,
        quantity: 1,
        backorderedQuantity: 0,
        subtotalMinor: 2499,
        discountMinor: 0,
        vatMinor: 500,
        totalMinor: 2999,
      },
    ],
    totals: { subtotalMinor: 2499, discountMinor: 0, netMinor: 2499, vatMinor: 500, totalMinor: 2999 },
    expiresAt: new Date(now.getTime() + 5 * 60_000).toISOString(),
    paidAt: null,
    expiredAt: null,
    refundedAt: null,
    createdAt: now.toISOString(),
    availableActions: ['pay'],
    paymentAttempts: [],
    refund: null,
    notifications: [],
    events: [{ type: 'order.created', message: 'Order created for £29.99. Awaiting payment.', createdAt: now.toISOString() }],
    serverTime: now.toISOString(),
    ...overrides,
  };
}

type Handler = (init?: RequestInit) => { status: number; body: unknown };
let routes: Record<string, Handler>;
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const key = `${init?.method ?? 'GET'} ${String(input).split('?')[0]}`;
  const handler = routes[key];
  if (!handler) throw new Error(`unexpected request ${key}`);
  const { status, body } = handler(init);
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
});

beforeEach(() => {
  routes = {};
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderAt(path: string, element: ReactNode, routePath: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CartProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={routePath} element={element} />
          </Routes>
        </MemoryRouter>
      </CartProvider>
    </QueryClientProvider>,
  );
}

describe('OrderPage', () => {
  it('offers simulated payment for a pending order and sends an idempotency key', async () => {
    routes[`GET /api/orders/${ORDER_ID}`] = () => ({ status: 200, body: order() });
    routes[`POST /api/orders/${ORDER_ID}/payments`] = () => ({
      status: 200,
      body: order({ status: 'confirmed', paymentStatus: 'paid', availableActions: ['refund'] }),
    });

    renderAt(`/orders/${ORDER_ID}`, <OrderPage />, '/orders/:orderId');

    expect(await screen.findByText(/Pay within/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /refund/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Pay £29\.99/ }));

    await screen.findByRole('button', { name: /Request full refund/ });
    expect(screen.getByText('Paid')).toBeInTheDocument();
    const payCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(JSON.parse(String(payCall?.[1]?.body))).toEqual({ outcome: 'success' });
    expect((payCall?.[1]?.headers as Record<string, string>)['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('shows no actions for an expired order', async () => {
    routes[`GET /api/orders/${ORDER_ID}`] = () => ({
      status: 200,
      body: order({ status: 'cancelled', paymentStatus: 'expired', availableActions: [] }),
    });
    renderAt(`/orders/${ORDER_ID}`, <OrderPage />, '/orders/:orderId');

    expect(await screen.findByText(/This order expired/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay/ })).not.toBeInTheDocument();
  });
});

describe('CheckoutPage', () => {
  beforeEach(() => {
    localStorage.setItem('fena.cart.v1', JSON.stringify([{ productId: 'prd_001', quantity: 1 }]));
    routes['GET /api/products'] = () => ({ status: 200, body: { products: [] } });
    routes['GET /api/demo/customers'] = () => ({ status: 404, body: {} });
  });

  it("shows the server's reason and blocks ordering when the coupon is invalid", async () => {
    routes['POST /api/orders/quote'] = () => ({
      status: 422,
      body: { error: { code: 'COUPON_EXPIRED', message: 'Coupon "SUMMER15" has expired.' } },
    });
    renderAt('/checkout', <CheckoutPage />, '/checkout');

    await userEvent.type(screen.getByLabelText(/Email address/), 'alice@example.com');
    await userEvent.type(screen.getByLabelText(/Discount coupon/), 'SUMMER15');

    expect(await screen.findByText('Coupon "SUMMER15" has expired.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Place order' })).toBeDisabled();
  });

  it('shows the server-calculated total before the order can be placed', async () => {
    routes['POST /api/orders/quote'] = () => ({
      status: 200,
      body: {
        customer: { name: 'Seán Murphy', deliveryCountry: 'IE', currency: 'EUR' },
        currency: 'EUR',
        vatRatePercent: 23,
        coupon: null,
        items: [
          { productId: 'prd_001', name: 'Oak Dining Table', unitPriceMinor: 57900, quantity: 1, backorderedQuantity: 0, subtotalMinor: 57900, discountMinor: 0, vatMinor: 13317, totalMinor: 71217 },
        ],
        totals: { subtotalMinor: 57900, discountMinor: 0, netMinor: 57900, vatMinor: 13317, totalMinor: 71217 },
      },
    });
    renderAt('/checkout', <CheckoutPage />, '/checkout');
    expect(screen.getByRole('button', { name: 'Place order' })).toBeDisabled();

    await userEvent.type(screen.getByLabelText(/Email address/), 'sean@example.ie');

    await waitFor(() => expect(screen.getByRole('button', { name: 'Place order' })).toBeEnabled());
    expect(screen.getByText('VAT 23%')).toBeInTheDocument();
    expect(screen.getAllByText('€712.17').length).toBeGreaterThan(0);
  });
});
