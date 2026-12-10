import { parseMoney } from '../money';
import { sameName } from '../merchants/normalize';
import type { TextItem, TextLine } from './pdfText';
import type { ParsedStatement, ParsedTransaction, Reconciliation, StatementParser, TxDetails, TxKind } from './types';

/**
 * BCR "George" account statements (English layout, checked against real statements from Dec 2026).
 *
 * Transactions are grouped per day: "Date: <day> Initial amount balance: X", a header, the rows, then
 * "Final transactions: <debits> <credits>" and "Final amount balance: Y". Each row starts with
 * "MM/DD/YYYY HH:MM" and its explanation wraps over several lines. Debit and Credit are right aligned.
 * There is no running balance per row, so reconciliation is per day and for the whole period.
 */

const NEAR = 4;
const DATETIME = /^(\d{2})\/(\d{2})\/(\d{4}) \d{2}:\d{2}$/;
const DAY = /^(\d{2})\/(\d{2})\/(\d{4})$/;

interface Columns {
  dateX: number;
  explX: number;
  refX: number;
  debitRight: number;
  creditRight: number;
}

interface Row {
  date: string;
  text: string[];
  refs: string[];
  debit: number;
  credit: number;
}

interface DayCheck {
  date: string;
  initial: number | null;
  rowsDebit: number;
  rowsCredit: number;
}

export const georgePdf: StatementParser = {
  id: 'bcr-george-pdf',

  detect(lines) {
    const head = lines.slice(0, 40).map((l) => l.text).join('\n');
    return /(BANCA COMERCIALA ROMANA|ROMANIAN COMMERCIAL BANK)/.test(head) && /ACCOUNT STATEMENT #/.test(head);
  },

  parse(lines) {
    return [parseGeorge(lines)];
  },
};

/** "01/05/2026" (month first) -> "2026-01-05". */
export function usDate(text: string): string | null {
  const m = DAY.exec(text.trim()) ?? DATETIME.exec(text.trim());
  if (!m) return null;
  return `${m[3]}-${m[1]}-${m[2]}`;
}

const amountOf = (item: TextItem | undefined) => (item ? (parseMoney(item.text)?.minor ?? null) : null);

function parseGeorge(lines: TextLine[]): ParsedStatement {
  const st: ParsedStatement = {
    bank: 'BCR',
    currency: 'RON',
    owner: null,
    periodFrom: null,
    periodTo: null,
    summary: null,
    transactions: [],
    skipped: [],
    reconciliation: { ok: false, badRows: 0, totals: null, messages: [] },
  };
  const messages: string[] = [];
  let cols: Columns | null = null;
  let page = 0;
  let inBody = false;
  let row: Row | null = null;
  let day: DayCheck | null = null;
  let opening: number | null = null;
  let closing: number | null = null;
  let periodTotals: { debit: number; credit: number } | null = null;
  let lastDayFinal: number | null = null;

  const closeRow = () => {
    if (row) {
      st.transactions.push(finishRow(row, st.owner ?? null));
      if (day) {
        day.rowsDebit += row.debit;
        day.rowsCredit += row.credit;
      }
    }
    row = null;
  };

  for (const line of lines) {
    if (line.page !== page) {
      page = line.page;
      inBody = false; // every page starts with the bank's header block
    }
    const first = line.items[0].text;
    if (/^Page \d+ of \d+$/.test(line.text)) continue;
    const period = /^period: (\S+) - (\S+)$/.exec(line.text);
    if (period) {
      st.periodFrom ??= usDate(period[1]);
      st.periodTo = usDate(period[2]) ?? st.periodTo;
      inBody = true;
      continue;
    }
    if (!inBody) continue;

    if (first === 'Owner:' && line.items[1]) {
      st.owner = line.items[1].text;
      continue;
    }
    if (first === 'Product currency' && line.items[1]) {
      st.currency = line.items[1].text;
      continue;
    }
    if (first === 'Operation Date') {
      const find = (t: string) => line.items.find((i) => i.text === t);
      const ref = find('Oper. Reference');
      const debit = find('Debit');
      const credit = find('Credit');
      if (ref && debit && credit) cols = { dateX: line.items[0].x, explX: ref.x, refX: ref.x, debitRight: debit.right, creditRight: credit.right };
      continue;
    }
    if (first === 'Value Date') continue;

    if (first === 'Date:') {
      closeRow();
      const date = usDate(line.items[1]?.text ?? '');
      const initial = amountOf(line.items.at(-1));
      day = { date: date ?? '', initial, rowsDebit: 0, rowsCredit: 0 };
      opening ??= initial;
      if (lastDayFinal !== null && initial !== null && initial !== lastDayFinal) {
        messages.push(`${date}: the day starts at ${fmt(initial)}, but the day before ended at ${fmt(lastDayFinal)}.`);
      }
      continue;
    }
    if (line.text.startsWith('Final transactions:')) {
      closeRow();
      if (line.items.length >= 3 && day && cols) {
        const debit = amountOf(line.items.find((i) => Math.abs(i.right - cols!.debitRight) <= NEAR)) ?? 0;
        const credit = amountOf(line.items.find((i) => Math.abs(i.right - cols!.creditRight) <= NEAR)) ?? 0;
        if (debit !== day.rowsDebit || credit !== day.rowsCredit) {
          messages.push(`${day.date}: the rows add up to −${fmt(day.rowsDebit)} / +${fmt(day.rowsCredit)}, the statement says −${fmt(debit)} / +${fmt(credit)}.`);
        }
      }
      continue;
    }
    if (line.text.startsWith('Final amount balance:')) {
      const final = amountOf(line.items.at(-1));
      if (day && day.initial !== null && final !== null && day.initial - day.rowsDebit + day.rowsCredit !== final) {
        messages.push(`${day.date}: ${fmt(day.initial)} − ${fmt(day.rowsDebit)} + ${fmt(day.rowsCredit)} should be ${fmt(final)}.`);
      }
      lastDayFinal = final;
      day = null;
      continue;
    }
    if (line.text.startsWith('Total transactions completed during the period:')) {
      closeRow();
      const amounts = line.items.slice(2).map((i) => parseMoney(i.text)?.minor).filter((m) => m !== undefined);
      if (amounts.length >= 2) periodTotals = { debit: amounts[amounts.length - 2], credit: amounts[amounts.length - 1] };
      continue;
    }
    if (line.text.startsWith('Final amount balance at:')) {
      closing = amountOf(line.items.at(-1));
      inBody = false; // legal text follows
      continue;
    }
    if (!cols) continue;

    if (Math.abs(line.items[0].x - cols.dateX) <= NEAR && DATETIME.test(first)) {
      closeRow();
      row = { date: usDate(first)!, text: [], refs: [], debit: 0, credit: 0 };
      addToRow(row, line.items.slice(1), cols);
      continue;
    }
    if (row) addToRow(row, line.items, cols);
  }
  closeRow();

  const outMinor = st.transactions.filter((t) => t.amountMinor < 0).reduce((s, t) => s - t.amountMinor, 0);
  const inMinor = st.transactions.filter((t) => t.amountMinor > 0).reduce((s, t) => s + t.amountMinor, 0);
  if (periodTotals) {
    if (periodTotals.debit !== outMinor) messages.push(`Debits add up to ${fmt(outMinor)}, the statement says ${fmt(periodTotals.debit)}.`);
    if (periodTotals.credit !== inMinor) messages.push(`Credits add up to ${fmt(inMinor)}, the statement says ${fmt(periodTotals.credit)}.`);
  } else {
    messages.push('No period totals found, so the totals could not be checked.');
  }
  if (opening !== null && closing !== null && opening - outMinor + inMinor !== closing) {
    messages.push(`Opening ${fmt(opening)} − ${fmt(outMinor)} + ${fmt(inMinor)} should be the closing balance ${fmt(closing)}.`);
  }
  if (opening !== null && closing !== null) st.summary = { openingMinor: opening, outMinor: periodTotals?.debit ?? outMinor, inMinor: periodTotals?.credit ?? inMinor, closingMinor: closing };
  const reconciliation: Reconciliation = { ok: messages.length === 0, badRows: 0, totals: { outMinor, inMinor }, messages };
  st.reconciliation = reconciliation;
  return st;
}

function addToRow(row: Row, items: TextItem[], cols: Columns) {
  for (const it of items) {
    if (Math.abs(it.right - cols.debitRight) <= NEAR) row.debit += amountOf(it) ?? 0;
    else if (Math.abs(it.right - cols.creditRight) <= NEAR) row.credit += amountOf(it) ?? 0;
    else if (it.x >= cols.refX - NEAR) row.refs.push(it.text);
    else row.text.push(it.text);
  }
}

/** Joins wrapped explanation lines. A line ending in "-" before a digit was cut inside a date ("06-01-" + "2026"). */
export function joinWrapped(parts: string[]): string {
  let out = '';
  for (const p of parts) {
    if (!out) out = p;
    else if (/-$/.test(out) && /^\d/.test(p)) out += p;
    else out += ` ${p}`;
  }
  return out.replace(/\s+/g, ' ').trim();
}

const LEGAL_SUFFIX = /\b(S\.?\s?R\.?\s?L\.?|S\.?\s?A\.?|SCS|SNC|PFA|II|IF|LTD|GMBH|SRL-D)\b\.?/gi;
const CITIES =
  /\b(CLUJ[- ]?NAPOCA|CLUJ|BUCURESTI|BUCHAREST|FLORESTI|ZALAU|ZALĂU|BRASOV|SIBIU|ORADEA|TIMISOARA|IASI|CONSTANTA|ARAD|BAIA MARE|TURDA|DEJ|APAHIDA|SATU MARE|ALBA IULIA|TARGU MURES|DUBLIN|LONDON|MADRID|BUDAPEST)\b\s*$/i;

/** "SALON LUNA NORD CLUJ-NAPOCA" -> "Salon Luna Nord"; "NORDLINE TRADING SRL - CJ" -> "Nordline Trading". */
export function cleanMerchant(raw: string): string {
  let s = raw
    .replace(/^(PAYU|MPY|EP|SUMUP|SQ|PAYPAL|ZTL|ZETTLE|IZ|STRIPE)\s*\*\s*/i, '')
    .replace(/\*+\d*\*?/g, ' ')
    .replace(/\s+-\s+[A-Z]{1,3}$/, '');
  for (let i = 0; i < 2; i++) s = s.replace(CITIES, '').replace(/[\s,.-]+$/, '');
  s = s.replace(LEGAL_SUFFIX, '').replace(/\s+/g, ' ').replace(/[\s,.-]+$/, '').trim();
  // Store numbers: "OMV 1079", "LIDL RO-218", "CAFE NOVA 5".
  s = s.replace(/(\s+(RO)?[-#]?\d+)+$/i, '').trim();
  if (!s) s = raw.trim();
  return s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s.'&/-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase()) : s;
}

function finishRow(row: Row, owner: string | null): ParsedTransaction {
  const text = joinWrapped(row.text);
  const out = row.debit > 0;
  const amountMinor = row.credit - row.debit;
  const details: TxDetails = {};
  const externalId = row.refs.find((r) => /^\d{10,}$/.test(r)) ?? null;

  const fee = /Comision:\s*([\d.,]+)\s*([A-Z]{3})/.exec(text);
  const feeMinor = fee ? (parseMoney(`${fee[1]} ${fee[2]}`)?.minor ?? 0) : 0;
  const paid = /Suma (?:platita|retrasa) ([\d.,]+) ([A-Z]{3})/.exec(text);
  if (paid && paid[2] !== 'RON') {
    const m = parseMoney(`${paid[1]} ${paid[2]}`);
    if (m?.currency) details.original = { minor: m.minor, currency: m.currency };
  }
  const card = /Nr card \d{6}X+(\d{4})/.exec(text);
  if (card) details.cardLast4 = card[1];

  let kind: TxKind = 'other';
  let description = text.slice(0, 80);

  if (/Retragere numerar/i.test(text)) {
    kind = 'atm';
    description = 'Cash withdrawal';
    const loc = location(text);
    if (loc) details.to = loc.name;
  } else if (/Tranzactie comerciant/i.test(text)) {
    const loc = location(text);
    const name = loc ? cleanMerchant(loc.name) : 'Card payment';
    if (loc) details.to = `${loc.name}${loc.country ? `, ${loc.country}` : ''}`;
    kind = out ? 'card_payment' : 'refund';
    description = name;
  } else {
    const payer = /Platitor:\s*([^;]+);/.exec(text)?.[1]?.trim();
    const payee = /Beneficiar:\s*([^;]+);/.exec(text)?.[1]?.trim();
    const detailsText = /Detalii:\s*(.*)$/.exec(text)?.[1]?.trim();
    if (detailsText) details.reference = detailsText;
    const counterparty = out ? payee : payer;
    if (counterparty) {
      if (out) details.to = counterparty;
      else details.from = counterparty;
      if (owner && sameName(counterparty, owner)) {
        kind = 'internal';
        description = out ? 'To own account' : 'From own account';
      } else {
        kind = out ? 'transfer_out' : 'transfer_in';
        description = `${out ? 'Transfer to' : 'Transfer from'} ${counterparty}`;
      }
    }
  }

  return {
    date: row.date,
    description,
    kind,
    amountMinor,
    feeMinor,
    balanceAfterMinor: null,
    externalId,
    details,
    flag: null,
  };
}

/** "Locatie: 000UM000 RO SALON LUNA NORD CLUJ-NAPOCA. Data_Ora: ..." -> name and country. Some rows have no terminal id. */
function location(text: string): { name: string; country: string | null } | null {
  const m = /Locatie:\s*(.+?)\.\s*Data_Ora/.exec(text);
  if (!m) return null;
  const tokens = m[1].split(' ');
  const isCountry = (t: string | undefined) => !!t && /^[A-Z]{2}$/.test(t);
  if (isCountry(tokens[1])) return { name: tokens.slice(2).join(' '), country: tokens[1] };
  if (isCountry(tokens[0])) return { name: tokens.slice(1).join(' '), country: tokens[0] };
  return { name: m[1], country: null };
}

const fmt = (minor: number) => (minor / 100).toFixed(2);
