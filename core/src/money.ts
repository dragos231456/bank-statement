/**
 * Money is stored as integers in hundredths of the currency unit ("minor units"), for every currency,
 * because Revolut prints every currency with two decimals (even HUF).
 */

const SYMBOLS: Record<string, string> = { '€': 'EUR', '£': 'GBP', $: 'USD', '¥': 'JPY', '₣': 'CHF', '₺': 'TRY', '₽': 'RUB', 'zł': 'PLN', 'lei': 'RON', '₹': 'INR' };

export interface Money {
  minor: number;
  currency: string | null;
}

const AMOUNT_RE = /^(-|−)?\s*([€£$¥₣₺₽₹]|[A-Z]{3}\s)?\s*(-|−)?\s*(\d{1,3}(?:[.,  ]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(\s[A-Z]{3}|zł|lei)?$/;

/** Parses "1,234.56 RON", "€150.00", "-£3.10", "1.234,56 EUR" or "4 830,00 HUF". Returns null if it isn't an amount. */
export function parseMoney(text: string): Money | null {
  const m = AMOUNT_RE.exec(text.trim());
  if (!m) return null;
  const [, sign1, prefix, sign2, num, suffix] = m;
  const minor = parseNumberMinor(num);
  if (minor === null) return null;
  const code = (prefix ?? suffix ?? '').trim();
  const currency = code ? (SYMBOLS[code] ?? code) : null;
  return { minor: sign1 || sign2 ? -minor : minor, currency };
}

/** "1,234.56" or "1.234,56" or "1 234,56" -> 123456. The last separator followed by one or two digits is the decimal mark. */
export function parseNumberMinor(num: string): number | null {
  const s = num.replace(/[  ]/g, ' ').trim();
  const dec = /[.,](\d{1,2})$/.exec(s);
  let intPart = dec ? s.slice(0, dec.index) : s;
  const frac = dec ? dec[1].padEnd(2, '0') : '00';
  intPart = intPart.replace(/[., ]/g, '');
  if (!/^\d+$/.test(intPart)) return null;
  return Number(intPart) * 100 + Number(frac);
}

export function formatMinor(minor: number, currency: string): string {
  return `${(minor / 100).toFixed(2)} ${currency}`;
}
