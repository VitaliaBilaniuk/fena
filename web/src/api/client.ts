import type { DemoCustomer, OrderDetails, OrderRequest, OrderSummary, PaymentStatus, Product, Quote } from './types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check your connection and try again.');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = body?.error;
    throw new ApiError(res.status, err?.code ?? 'UNKNOWN', err?.message ?? `Request failed (${res.status})`, err?.details);
  }
  return body as T;
}

const post = <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers });

export const api = {
  products: () => request<{ products: Product[] }>('/products').then((r) => r.products),
  quote: (body: OrderRequest) => post<Quote>('/orders/quote', body),
  createOrder: (body: OrderRequest, idempotencyKey: string) => post<OrderDetails>('/orders', body, { 'idempotency-key': idempotencyKey }),
  listOrders: (params: { email?: string; paymentStatus?: PaymentStatus | ''; cursor?: string }) => {
    const q = new URLSearchParams({ limit: '20' });
    if (params.email) q.set('email', params.email);
    if (params.paymentStatus) q.set('paymentStatus', params.paymentStatus);
    if (params.cursor) q.set('cursor', params.cursor);
    return request<{ orders: OrderSummary[]; nextCursor: string | null }>(`/orders?${q}`);
  },
  order: (id: string) => request<OrderDetails>(`/orders/${id}`),
  pay: (id: string, outcome: 'success' | 'failure') =>
    post<OrderDetails>(`/orders/${id}/payments`, { outcome }, { 'idempotency-key': crypto.randomUUID() }),
  refund: (id: string) => post<OrderDetails>(`/orders/${id}/refund`),
  retryNotification: (orderId: string, notificationId: string) =>
    post<OrderDetails>(`/orders/${orderId}/notifications/${notificationId}/retry`),
  demoCustomers: () => request<{ customers: DemoCustomer[] }>('/demo/customers').then((r) => r.customers),
};
