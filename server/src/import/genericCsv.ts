import { normalizeText } from '../merchants/normalize';
import { amountParser, dateParser, findColumn, headerKey } from './csv';
import { cleanMerchant } from './georgePdf';
import { type CsvParser, finishStatement } from './revolutCsv';
import type { ParsedTransaction, TxDetails, TxKind } from './types';

/** Header names banks use, English and Romanian, best first. Compared after `headerKey`. */
const NAMES = {
  date: ['transaction date', 'booking date', 'data tranzactiei', 'data tranzactie', 'data operatiunii', 'data operatiune', 'data inregistrarii', 'data contabila', 'posting date', 'completed date', 'started date', 'date', 'data', 'value date', 'data valutei', 'data procesarii'],
  description: ['description', 'descriere', 'descriere tranzactie', 'detalii tranzactie', 'transaction details', 'details', 'detalii', 'explicatii', 'explicatie', 'narrative', 'memo', 'text', 'merchant', 'comerciant', 'tranzactie'],
  counterparty: ['counterparty', 'counterparty name', 'partner name', 'partner', 'partener', 'beneficiary', 'beneficiar', 'nume beneficiar', 'payee', 'payer', 'platitor', 'nume platitor', 'recipient', 'name', 'nume'],
  amount: ['amount', 'transaction amount', 'suma', 'suma tranzactiei', 'sum', 'value', 'valoare', 'amount in account currency'],
  debit: ['debit', 'debit amount', 'suma debit', 'sume debit', 'money out', 'paid out', 'withdrawal', 'withdrawals', 'iesiri', 'plati'],
  credit: ['credit', 'credit amount', 'suma credit', 'sume credit', 'money in', 'paid in', 'deposit', 'deposits', 'intrari', 'incasari'],
  currency: ['currency', 'moneda', 'valuta', 'ccy', 'currency code', 'account currency'],
  balance: ['balance', 'running balance', 'balance after', 'sold', 'sold final', 'sold dupa tranzactie', 'sold disponibil'],
  reference: ['reference', 'referinta', 'ref', 'payment reference', 'detalii plata'],
  id: ['transaction id', 'id tranzactie', 'reference id', 'numar referinta', 'nr referinta', 'id'],
  type: ['type', 'transaction type', 'tip', 'tip tranzactie', 'tip operatiune'],
  state: ['state', 'status', 'stare'],
};
type Field = keyof typeof NAMES;
const COUNTERPARTY_WORDS = new Set(['beneficiar', 'beneficiary', 'platitor', 'payer', 'payee', 'counterparty', 'partner', 'partener', 'name', 'nume', 'or', 'sau', 'si', 'and', 'recipient', 'destinatar']);

/** The header row: within the first rows, the one naming a date and an amount (or debit and credit). */
function findHeader(rows: string[][]): { at: number; col: Record<Field, number> } | null {
  for (let at = 0; at < Math.min(rows.length, 40); at++) {
    const h = rows[at].map(headerKey);
    const col = Object.fromEntries(Object.entries(NAMES).map(([k, names]) => [k, findColumn(h, names)])) as Record<Field, number>;
    if (col.date >= 0 && (col.amount >= 0 || (col.debit >= 0 && col.credit >= 0)) && (col.description >= 0 || col.counterparty >= 0)) {
      // "Beneficiar / Platitor", "Payee or payer": any header made of counterparty words.
      if (col.counterparty < 0) col.counterparty = h.findIndex((x) => x !== '' && x.split(' ').every((w) => COUNTERPARTY_WORDS.has(w)));
      // A column can't be two things: "Description" wins over "Name", "Amount" over "Value".
      if (col.counterparty === col.description) col.counterparty = -1;
      return { at, col };
    }
  }
  return null;
}

const SKIP_STATES = /^(reverted|declined|failed|pending|cancell?ed|anulat[a]?|respins[a]?|in asteptare|refuzat[a]?)$/;
const CURRENCY_IN_HEADER = /\(([A-Z]{3})\)|\b([A-Z]{3})$/;

/** Kind from the bank's wording; money out with no better clue is a payment (it counts), money in a transfer (it may be income). */
export function genericKind(text: string, out: boolean, hasCounterparty: boolean): TxKind {
  const t = normalizeText(text);
  if (/\b(atm|cash withdrawal|retragere numerar|retragere de numerar|numerar)\b/.test(t)) return out ? 'atm' : 'transfer_in';
  if (/\b(exchange|exchanged|schimb valutar|conversie)\b/.test(t)) return 'exchange';
  if (/\b(refund|rambursare|retur|chargeback|anulare tranzactie)\b/.test(t) && !out) return 'refund';
  if (/^(fee|comision|taxa|commission|abonament)\b/.test(t)) return out ? 'fee' : 'refund';
  if (/\b(pos|card|comerciant|purchase|cumparare|tranzactie comerciant|apple pay|google pay)\b/.test(t)) return out ? 'card_payment' : 'refund';
  if (/\b(transfer|virament|ordin de plata|incasare|plata|payment|instant|sepa|iban)\b/.test(t) || hasCounterparty) return out ? 'transfer_out' : 'transfer_in';
  return out ? 'card_payment' : 'transfer_in';
}

/**
 * Any bank's CSV with a header row: the columns are found by name. Rows of one currency become one
 * statement; a file without a currency column is in the main currency.
 */
export const genericCsv: CsvParser = {
  id: 'generic-csv',
  detect: (rows) => findHeader(rows) !== null,
  parse(rows, ctx) {
    const found = findHeader(rows)!;
    const { col } = found;
    const header = rows[found.at];
    const body = rows.slice(found.at + 1).filter((r) => r.length > 1);
    const cell = (r: string[], f: Field) => (col[f] >= 0 ? (r[col[f]] ?? '').trim() : '');
    const num = amountParser(body.flatMap((r) => [cell(r, 'amount'), cell(r, 'debit'), cell(r, 'credit'), cell(r, 'balance')]).filter(Boolean));
    const date = dateParser(body.map((r) => cell(r, 'date')));
    const notes: string[] = [];
    const headerCurrency = [col.amount, col.debit, col.balance]
      .filter((i) => i >= 0)
      .map((i) => CURRENCY_IN_HEADER.exec(header[i].trim()))
      .map((m) => m?.[1] ?? m?.[2])
      .find(Boolean);
    const fallbackCurrency = headerCurrency ?? ctx.baseCurrency;
    if (col.currency < 0 && !headerCurrency) {
      if (!ctx.baseCurrency) throw new Error('This CSV has no currency column, and no main currency is set yet. Import a statement with a currency first, or add a Currency column.');
      notes.push(`The file names no currency, so ${ctx.baseCurrency} (your main currency) was assumed.`);
    }

    const skipped = new Map<string, number>();
    const skip = (s: string) => skipped.set(s, (skipped.get(s) ?? 0) + 1);
    const byCurrency = new Map<string, { tx: ParsedTransaction; i: number }[]>();
    const seen = new Map<string, number>();
    body.forEach((r, i) => {
      const state = normalizeText(cell(r, 'state'));
      if (state && SKIP_STATES.test(state)) return skip(state.charAt(0).toUpperCase() + state.slice(1));
      const day = date(cell(r, 'date'));
      let amount: number | null;
      if (col.amount >= 0 && cell(r, 'amount')) amount = num(cell(r, 'amount'));
      else {
        const debit = num(cell(r, 'debit'));
        const credit = num(cell(r, 'credit'));
        amount = debit === null && credit === null ? null : (credit ? Math.abs(credit) : 0) - (debit ? Math.abs(debit) : 0);
      }
      if (!day || amount === null) return skip('Rows without a date or amount (totals, notes)');
      if (amount === 0) return skip('Rows of zero');
      const currency = (cell(r, 'currency').toUpperCase().match(/^[A-Z]{3}$/)?.[0] ?? fallbackCurrency)!;
      const out = amount < 0;
      const rawDesc = cell(r, 'description');
      const party = cell(r, 'counterparty');
      const reference = cell(r, 'reference');
      const kind = genericKind([cell(r, 'type'), rawDesc, party].join(' '), out, party !== '');
      const details: TxDetails = {};
      let description: string;
      if (kind === 'transfer_out' || kind === 'transfer_in') {
        const name = party || rawDesc;
        description = `Transfer ${out ? 'to' : 'from'} ${name}`;
        if (out) details.to = name;
        else details.from = name;
      } else if (kind === 'card_payment' || kind === 'refund') {
        description = cleanMerchant(party || rawDesc);
        if (party && rawDesc) details.to = rawDesc;
      } else if (kind === 'atm') description = 'Cash withdrawal';
      else description = rawDesc || party;
      if (reference && reference !== rawDesc) details.reference = reference;
      else if (rawDesc && rawDesc !== description && !details.to) details.reference = rawDesc;
      const balance = col.balance >= 0 ? num(cell(r, 'balance')) : null;
      const id = cell(r, 'id');
      // Identical rows in one file (two coffees, same price, same day, no balance) are both kept.
      const key = [currency, day, description, amount, balance].join('|');
      const n = seen.get(key) ?? 0;
      seen.set(key, n + 1);
      const tx: ParsedTransaction = {
        date: day,
        description: description || 'Unknown',
        kind,
        amountMinor: amount,
        feeMinor: 0,
        balanceAfterMinor: balance,
        externalId: id || null,
        details,
        flag: null,
        occurrence: n,
      };
      const list = byCurrency.get(currency) ?? [];
      list.push({ tx, i });
      byCurrency.set(currency, list);
    });

    const skippedList = [...skipped].map(([section, n]) => ({ section, rows: n }));
    return [...byCurrency].map(([currency, list], k) => {
      // Many banks list the newest first: put the file in date order, keeping each day's order.
      const newestFirst = list.length > 1 && list[0].tx.date > list[list.length - 1].tx.date;
      const ordered = (newestFirst ? [...list].reverse() : list).map((x, j) => ({ ...x, j })).sort((a, b) => (a.tx.date < b.tx.date ? -1 : a.tx.date > b.tx.date ? 1 : a.j - b.j));
      return finishStatement('CSV', currency, ordered.map((x) => x.tx), k === 0 ? skippedList : [], notes);
    });
  },
};
