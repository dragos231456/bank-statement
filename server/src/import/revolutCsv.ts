import { amountParser, findColumn, headerKey } from './csv';
import { inferKind } from './revolutPdf';
import type { ParsedStatement, ParsedTransaction, Reconciliation, TxKind } from './types';

export interface CsvContext {
  /** Main currency, assumed when a file names none. */
  baseCurrency: string | null;
}

export interface CsvParser {
  id: string;
  detect(rows: string[][]): boolean;
  parse(rows: string[][], ctx: CsvContext): ParsedStatement[];
}

const REVOLUT_HEADERS = ['type', 'started date', 'completed date', 'description', 'amount', 'currency', 'state'];

/** Revolut's own kinds of row. TRANSFER is read from its wording, like the PDF. */
function kindOf(type: string, description: string, amountMinor: number): TxKind {
  const out = amountMinor < 0;
  const d = description.toLowerCase();
  if (/\b(pocket|savings|vault)\b/.test(d)) return 'internal';
  switch (type) {
    case 'CARD_PAYMENT':
      return out ? 'card_payment' : 'refund';
    case 'CARD_REFUND':
    case 'REFUND':
      return out ? 'card_payment' : 'refund';
    case 'TOPUP':
      return 'topup';
    case 'EXCHANGE':
      return 'exchange';
    case 'ATM':
      return 'atm';
    case 'FEE':
    case 'CHARGE':
    case 'TAX':
      return out ? 'fee' : 'refund';
    case 'CASHBACK':
    case 'REWARD':
    case 'INTEREST':
      return 'other';
    case 'TRANSFER': {
      const k = inferKind(description, amountMinor, false);
      return k === 'other' || k === 'fee' ? (out ? 'transfer_out' : 'transfer_in') : k;
    }
    default:
      return inferKind(description, amountMinor, false);
  }
}

/** "To Ana Pop" / "From Ana Pop" in the CSV is "Transfer to Ana Pop" in the PDF: same wording, same destination. */
function transferDescription(description: string): string {
  const m = /^(to|from) (.+)$/i.exec(description.trim());
  return m ? `Transfer ${m[1].toLowerCase()} ${m[2]}` : description;
}

/** The CSV export of the Revolut app (Statement → Excel/CSV): one file, every currency, a running balance per currency. */
export const revolutCsv: CsvParser = {
  id: 'revolut-csv',
  detect(rows) {
    const h = (rows[0] ?? []).map(headerKey);
    return REVOLUT_HEADERS.every((n) => h.includes(n));
  },
  parse(rows) {
    const h = rows[0].map(headerKey);
    const col = (names: string[]) => findColumn(h, names);
    const c = {
      type: col(['type']),
      product: col(['product']),
      started: col(['started date']),
      completed: col(['completed date']),
      description: col(['description']),
      amount: col(['amount']),
      fee: col(['fee']),
      currency: col(['currency']),
      state: col(['state']),
      balance: col(['balance']),
    };
    const body = rows.slice(1);
    const num = amountParser(body.flatMap((r) => [r[c.amount] ?? '', r[c.balance] ?? '']));
    const skipped = new Map<string, number>();
    const skip = (section: string) => skipped.set(section, (skipped.get(section) ?? 0) + 1);

    interface Raw {
      at: string;
      currency: string;
      description: string;
      type: string;
      amount: number;
      fee: number;
      balance: number | null;
    }
    const byCurrency = new Map<string, Raw[]>();
    for (const r of body) {
      const state = (r[c.state] ?? '').toUpperCase();
      if (state && state !== 'COMPLETED') {
        skip(state.charAt(0) + state.slice(1).toLowerCase());
        continue;
      }
      const product = c.product >= 0 ? (r[c.product] ?? '') : '';
      if (product && !/^current$/i.test(product)) {
        skip(`${product} (other Revolut product)`);
        continue;
      }
      const at = (r[c.completed] || r[c.started] || '').trim();
      const amount = num(r[c.amount] ?? '');
      const currency = (r[c.currency] ?? '').trim().toUpperCase();
      if (!/^\d{4}-\d{2}-\d{2}/.test(at) || amount === null || !/^[A-Z]{3}$/.test(currency)) {
        skip('Unreadable rows');
        continue;
      }
      const list = byCurrency.get(currency) ?? [];
      list.push({
        at,
        currency,
        description: (r[c.description] ?? '').trim(),
        type: (r[c.type] ?? '').trim().toUpperCase(),
        amount,
        fee: c.fee >= 0 ? Math.abs(num(r[c.fee] ?? '') ?? 0) : 0,
        balance: c.balance >= 0 ? num(r[c.balance] ?? '') : null,
      });
      byCurrency.set(currency, list);
    }

    const statements: ParsedStatement[] = [];
    for (const [currency, raws] of byCurrency) {
      // Balances follow completion order; the export is usually already in it.
      const list = raws.map((r, i) => ({ r, i })).sort((a, b) => (a.r.at < b.r.at ? -1 : a.r.at > b.r.at ? 1 : a.i - b.i)).map((x) => x.r);
      // The Amount column leaves the fee out; tell which way this export does it from the balances.
      const chainOk = (withFee: boolean) =>
        list.filter((r, i) => i > 0 && r.balance !== null && list[i - 1].balance !== null && list[i - 1].balance! + r.amount - (withFee ? r.fee : 0) === r.balance).length;
      const subtractFee = chainOk(true) >= chainOk(false);
      const transactions: ParsedTransaction[] = list.map((r) => {
        const amountMinor = subtractFee ? r.amount - r.fee : r.amount;
        const kind = kindOf(r.type, r.description, amountMinor);
        const transfer = kind === 'transfer_out' || kind === 'transfer_in';
        const description = transfer ? transferDescription(r.description) : r.description;
        const name = transfer ? /^transfer (?:to|from) (.+)$/i.exec(description)?.[1] : undefined;
        return {
          date: r.at.slice(0, 10),
          description,
          kind,
          amountMinor,
          feeMinor: r.fee,
          balanceAfterMinor: r.balance,
          externalId: null,
          details: name ? (kind === 'transfer_out' ? { to: name } : { from: name }) : {},
          flag: null,
        };
      });
      // Skipped rows are listed once, with the first currency.
      statements.push(finishStatement('Revolut', currency, transactions, statements.length ? [] : [...skipped].map(([section, n]) => ({ section, rows: n }))));
    }
    return statements;
  },
};

/** Period, totals and the running-balance check, shared by the CSV parsers. */
export function finishStatement(bank: string, currency: string, transactions: ParsedTransaction[], skipped: ParsedStatement['skipped'], notes: string[] = []): ParsedStatement {
  const dates = transactions.map((t) => t.date).sort();
  let outMinor = 0;
  let inMinor = 0;
  for (const t of transactions) {
    if (t.amountMinor < 0) outMinor -= t.amountMinor;
    else inMinor += t.amountMinor;
  }
  const reconciliation = checkBalances(transactions, notes);
  const first = transactions[0];
  const last = transactions[transactions.length - 1];
  const summary =
    first && first.balanceAfterMinor !== null && last.balanceAfterMinor !== null
      ? { openingMinor: first.balanceAfterMinor - first.amountMinor, outMinor, inMinor, closingMinor: last.balanceAfterMinor }
      : null;
  return { bank, currency, periodFrom: dates[0] ?? null, periodTo: dates[dates.length - 1] ?? null, summary, transactions, skipped, reconciliation };
}

/** Each balance must be the previous one plus the row's amount. A file without balances can't be checked, so it isn't "ok". */
function checkBalances(txs: ParsedTransaction[], notes: string[]): Reconciliation {
  const messages = [...notes];
  let badRows = 0;
  if (!txs.length) return { ok: messages.length === 0, badRows, totals: null, messages };
  if (txs.some((t) => t.balanceAfterMinor === null)) {
    messages.push('This file has no running balance, so its rows could not be checked. Compare the total with your bank.');
    return { ok: false, badRows, totals: null, messages };
  }
  for (let i = 1; i < txs.length; i++) {
    const expected = txs[i - 1].balanceAfterMinor! + txs[i].amountMinor;
    if (expected !== txs[i].balanceAfterMinor) {
      txs[i].flag = `Balance should be ${(expected / 100).toFixed(2)}, the file says ${(txs[i].balanceAfterMinor! / 100).toFixed(2)}`;
      badRows++;
    }
  }
  if (badRows) messages.push(`${badRows} row(s) don't follow from the previous balance.`);
  return { ok: badRows === 0 && notes.length === 0, badRows, totals: null, messages };
}
