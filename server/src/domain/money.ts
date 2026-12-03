import type { Currency } from './types.js';

const LOCALE: Record<Currency, string> = { GBP: 'en-GB', EUR: 'en-IE' };

export function formatMoney(minor: number, currency: Currency): string {
  return new Intl.NumberFormat(LOCALE[currency], { style: 'currency', currency }).format(minor / 100);
}

export function formatPercent(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;
}
