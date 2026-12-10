import type { Category, TxKind } from './types';

const formatters = new Map<string, Intl.NumberFormat>();

/** 123456 minor units -> "1,234.56 RON". */
export function money(minor: number, currency: string | null | undefined, opts: { sign?: boolean; whole?: boolean } = {}): string {
  const cur = currency ?? '';
  const key = `${cur}|${opts.whole}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat('en-GB', { minimumFractionDigits: opts.whole ? 0 : 2, maximumFractionDigits: opts.whole ? 0 : 2 });
    formatters.set(key, f);
  }
  const s = f.format(Math.abs(minor) / 100);
  const sign = minor < 0 ? '−' : opts.sign && minor > 0 ? '+' : '';
  return `${sign}${s}${cur ? ` ${cur}` : ''}`;
}

export function shortDate(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function monthLabel(month: string): string {
  return new Date(`${month}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
}

export const KIND_LABELS: Record<TxKind, string> = {
  card_payment: 'Card payment',
  transfer_out: 'Transfer out',
  transfer_in: 'Transfer in',
  topup: 'Top-up',
  exchange: 'Exchange',
  internal: 'Own accounts',
  atm: 'Cash withdrawal',
  fee: 'Fee',
  refund: 'Refund',
  other: 'Other',
};

/** CSS color of a category in charts: its slot hue, or gray for Uncategorized and the tail. */
export function categoryColor(cat: Category | undefined): string {
  if (!cat) return 'var(--series-other)';
  if (cat.slug === 'uncategorized') return 'var(--series-uncat)';
  return cat.slot ? `var(--series-${cat.slot})` : 'var(--series-other)';
}
