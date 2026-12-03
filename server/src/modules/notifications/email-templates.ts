import { formatMoney } from '../../domain/money.js';
import type { Currency } from '../../domain/types.js';

export interface EmailOrderSnapshot {
  reference: string;
  customerName: string;
  currency: Currency;
  vatRateBps: number;
  couponCode: string | null;
  items: { name: string; quantity: number; unitPriceMinor: number; totalMinor: number; backordered: number }[];
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface RenderedEmail {
  subject: string;
  body: string;
}

/**
 * Plain-text bodies keep the simulation simple. They're rendered when the notification is
 * created (inside the payment/refund transaction) so the email reflects the order at that moment.
 */
export function renderOrderConfirmation(o: EmailOrderSnapshot): RenderedEmail {
  const m = (minor: number) => formatMoney(minor, o.currency);
  const lines = o.items.map(
    (i) =>
      `  ${i.quantity} × ${i.name} @ ${m(i.unitPriceMinor)} (ex VAT) = ${m(i.totalMinor)} incl. VAT` +
      (i.backordered > 0 ? `  [${i.backordered} on backorder]` : ''),
  );
  return {
    subject: `Order confirmed: ${o.reference}`,
    body: [
      `Hi ${o.customerName},`,
      '',
      `Thank you for your order. Your payment was successful and order ${o.reference} is confirmed.`,
      '',
      'Items:',
      ...lines,
      '',
      `Subtotal (ex VAT): ${m(o.subtotalMinor)}`,
      ...(o.discountMinor > 0 ? [`Discount${o.couponCode ? ` (${o.couponCode})` : ''}: -${m(o.discountMinor)}`] : []),
      `VAT (${o.vatRateBps / 100}%): ${m(o.vatMinor)}`,
      `Total paid: ${m(o.totalMinor)}`,
      '',
      'The Fena Shop team',
    ].join('\n'),
  };
}

export function renderRefundConfirmation(o: Pick<EmailOrderSnapshot, 'reference' | 'customerName' | 'currency' | 'totalMinor'>): RenderedEmail {
  return {
    subject: `Refund processed: ${o.reference}`,
    body: [
      `Hi ${o.customerName},`,
      '',
      `Your full refund of ${formatMoney(o.totalMinor, o.currency)} for order ${o.reference} has been processed.`,
      'It may take a few working days to appear on your statement.',
      '',
      'The Fena Shop team',
    ].join('\n'),
  };
}
