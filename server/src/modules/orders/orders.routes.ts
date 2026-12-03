import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { NotificationsService } from '../notifications/notifications.service.js';
import type { RefundsService } from '../refunds/refunds.service.js';
import type { OrderQueries } from './order-queries.js';
import type { OrdersService } from './orders.service.js';

const OrderRequestBody = z.object({
  email: z.string().trim().pipe(z.email().max(254)),
  items: z
    .array(
      z.object({
        productId: z.string().min(1).max(64),
        quantity: z.number().int().min(1).max(100),
      }),
    )
    .min(1, 'An order needs at least one product')
    .max(50),
  couponCode: z.string().trim().max(64).nullish(),
});

const IdempotencyHeaders = z.object({
  'idempotency-key': z.string().min(8).max(128).optional(),
});

const OrderIdParams = z.object({ orderId: z.uuid() });

export interface OrdersRouteDeps {
  orders: OrdersService;
  queries: OrderQueries;
  refunds: RefundsService;
  notifications: NotificationsService;
}

export const ordersRoutes = (deps: OrdersRouteDeps): FastifyPluginAsyncZod =>
  async (app) => {
    app.post('/orders/quote', { schema: { body: OrderRequestBody } }, async (req) => deps.orders.quote(req.body));

    app.post('/orders', { schema: { body: OrderRequestBody, headers: IdempotencyHeaders } }, async (req, reply) => {
      const { order, replayed } = await deps.orders.createOrder(req.body, req.headers['idempotency-key']);
      if (replayed) reply.header('idempotent-replayed', 'true');
      return reply.code(replayed ? 200 : 201).send(order);
    });

    app.get(
      '/orders',
      {
        schema: {
          querystring: z.object({
            email: z.string().max(254).optional(),
            paymentStatus: z.enum(['pending', 'paid', 'expired', 'refund_pending', 'refunded']).optional(),
            limit: z.coerce.number().int().min(1).max(100).default(20),
            cursor: z.string().max(512).optional(),
          }),
        },
      },
      async (req) => deps.queries.listOrders(req.query),
    );

    app.get('/orders/:orderId', { schema: { params: OrderIdParams } }, async (req) => deps.queries.getOrder(req.params.orderId));

    app.post(
      '/orders/:orderId/payments',
      {
        schema: {
          params: OrderIdParams,
          headers: IdempotencyHeaders,
          // Simulation switch: what the (fake) payment provider should answer.
          body: z.object({ outcome: z.enum(['success', 'failure']) }),
        },
      },
      async (req) => deps.orders.pay(req.params.orderId, req.body.outcome, req.headers['idempotency-key']),
    );

    app.post('/orders/:orderId/refund', { schema: { params: OrderIdParams } }, async (req, reply) => {
      const order = await deps.refunds.requestRefund(req.params.orderId);
      return reply.code(202).send(order);
    });

    app.post(
      '/orders/:orderId/notifications/:notificationId/retry',
      { schema: { params: OrderIdParams.extend({ notificationId: z.uuid() }) } },
      async (req, reply) => {
        await deps.notifications.retry(req.params.orderId, req.params.notificationId);
        return reply.code(202).send(await deps.queries.getOrder(req.params.orderId));
      },
    );
  };
