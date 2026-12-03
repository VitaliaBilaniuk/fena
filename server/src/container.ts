import type { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Config } from './config.js';
import type { Db } from './db/database.js';
import { NotificationsService } from './modules/notifications/notifications.service.js';
import { ExpiryService } from './modules/orders/expiry.service.js';
import { OrderQueries } from './modules/orders/order-queries.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { RefundsService } from './modules/refunds/refunds.service.js';
import { JobQueue } from './queue/boss.js';
import { SimulatedEmailSender, type EmailSender } from './simulators/email-sender.js';
import { SimulatedRefundProvider, type RefundProvider } from './simulators/refund-provider.js';

export interface Services {
  queries: OrderQueries;
  orders: OrdersService;
  expiry: ExpiryService;
  refunds: RefundsService;
  notifications: NotificationsService;
}

/**
 * Composition root: the only place that wires concrete implementations together.
 * Swapping a simulator for a real provider (SES, Stripe, ...) is a change here only.
 */
export function createServices(
  deps: { db: Db; boss: PgBoss; config: Config; logger: Logger },
  overrides: { emailSender?: EmailSender; refundProvider?: RefundProvider } = {},
): Services {
  const { db, boss, config, logger } = deps;
  const queue = new JobQueue(boss);
  const queries = new OrderQueries(db);
  const emailSender = overrides.emailSender ?? new SimulatedEmailSender(config.EMAIL_FAILURE_RATE, logger);
  const refundProvider =
    overrides.refundProvider ?? new SimulatedRefundProvider(config.REFUND_FAILURE_RATE, config.REFUND_PROCESSING_DELAY_MS);
  const notifications = new NotificationsService(db, queue, emailSender);
  return {
    queries,
    notifications,
    orders: new OrdersService(db, queue, queries, notifications, config),
    expiry: new ExpiryService(db),
    refunds: new RefundsService(db, queue, refundProvider, notifications, queries),
  };
}
