import type { Db } from '../db';
import { getSetting, transaction } from '../db';

const API = 'https://api.frankfurter.dev/v1';
/** Weekends and holidays have no ECB rate; look this far back for the latest earlier one. */
const LOOKBACK_DAYS = 10;

export function baseCurrency(db: Db): string | null {
  return getSetting(db, 'base_currency');
}

export interface FxResult {
  converted: number;
  missing: number;
  error: string | null;
}

/**
 * Fills base_amount_minor for every transaction that has none: copies it when the currency is the base
 * currency, otherwise converts with the ECB rate of the transaction's date (fetched once, cached in fx_rates).
 * Requests carry only dates and currency codes.
 */
export async function fillBaseAmounts(db: Db, fetchFn: typeof fetch = fetch): Promise<FxResult> {
  const base = baseCurrency(db);
  if (!base) return { converted: 0, missing: 0, error: null };
  db.prepare('UPDATE transactions SET base_amount_minor = amount_minor WHERE base_amount_minor IS NULL AND currency = ?').run(base);

  const pending = db
    .prepare('SELECT currency, MIN(date) AS minDate, MAX(date) AS maxDate FROM transactions WHERE base_amount_minor IS NULL GROUP BY currency')
    .all() as { currency: string; minDate: string; maxDate: string }[];
  if (!pending.length) return { converted: 0, missing: 0, error: null };

  const currencies = [...new Set([...pending.map((p) => p.currency), base])].filter((c) => c !== 'EUR');
  const from = shiftDate(pending.reduce((m, p) => (p.minDate < m ? p.minDate : m), pending[0].minDate), -LOOKBACK_DAYS);
  const to = pending.reduce((m, p) => (p.maxDate > m ? p.maxDate : m), pending[0].maxDate);

  let error: string | null = null;
  if (currencies.length) {
    try {
      await fetchRates(db, from, to, currencies, fetchFn);
    } catch (err) {
      error = `Could not fetch exchange rates: ${(err as Error).message}`;
    }
  }
  const converted = convertPending(db, base);
  const missing = (db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE base_amount_minor IS NULL').get() as { n: number }).n;
  return { converted, missing, error: missing ? (error ?? `${missing} transaction(s) have no exchange rate.`) : null };
}

async function fetchRates(db: Db, from: string, to: string, currencies: string[], fetchFn: typeof fetch) {
  const url = `${API}/${from}..${to}?base=EUR&symbols=${currencies.join(',')}`;
  const res = await fetchFn(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { rates: Record<string, Record<string, number>> };
  const insert = db.prepare('INSERT OR REPLACE INTO fx_rates(date, currency, rate_per_eur) VALUES (?, ?, ?)');
  transaction(db, () => {
    for (const [date, rates] of Object.entries(body.rates ?? {})) for (const [cur, rate] of Object.entries(rates)) insert.run(date, cur, rate);
  });
}

function convertPending(db: Db, base: string): number {
  const rows = db.prepare('SELECT id, date, currency, amount_minor AS amount FROM transactions WHERE base_amount_minor IS NULL').all() as {
    id: number;
    date: string;
    currency: string;
    amount: number;
  }[];
  const rateStmt = db.prepare('SELECT rate_per_eur AS rate FROM fx_rates WHERE currency = ? AND date <= ? AND date >= ? ORDER BY date DESC LIMIT 1');
  const rateOn = (cur: string, date: string): number | null => {
    if (cur === 'EUR') return 1;
    const row = rateStmt.get(cur, date, shiftDate(date, -LOOKBACK_DAYS)) as { rate: number } | undefined;
    return row?.rate ?? null;
  };
  const update = db.prepare('UPDATE transactions SET base_amount_minor = ? WHERE id = ?');
  let n = 0;
  transaction(db, () => {
    for (const r of rows) {
      const from = rateOn(r.currency, r.date);
      const into = rateOn(base, r.date);
      if (from === null || into === null) continue;
      update.run(Math.round((r.amount * into) / from), r.id);
      n++;
    }
  });
  return n;
}

/** Changing the base currency recomputes every converted amount. */
export async function setBaseCurrency(db: Db, currency: string, fetchFn: typeof fetch = fetch): Promise<FxResult> {
  transaction(db, () => {
    db.prepare("INSERT INTO settings(key, value) VALUES ('base_currency', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(currency);
    db.prepare('UPDATE transactions SET base_amount_minor = NULL').run();
  });
  return fillBaseAmounts(db, fetchFn);
}

export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
