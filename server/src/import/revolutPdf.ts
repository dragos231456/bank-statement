import { sameName } from '../merchants/normalize';
import { parseMoney } from '../money';
import { EN, type Labels, LANGUAGES, parseDate } from './labels';
import type { TextItem, TextLine } from './pdfText';
import type { ParsedStatement, ParsedTransaction, Reconciliation, StatementParser, TxDetails, TxKind } from './types';

/** Column positions read from a table header. Amounts in Money out / Money in are left aligned, Balance is right aligned. */
interface Columns {
  dateX: number;
  descX: number;
  outX: number;
  inX: number;
  balanceRight: number | null;
}

const NEAR = 4;

interface RowDraft {
  tx: ParsedTransaction;
  hasCard: boolean;
}

export const revolutPdf: StatementParser = {
  id: 'revolut-pdf',

  detect(lines) {
    const head = lines.slice(0, 40).map((l) => l.text).join('\n');
    return /Revolut/i.test(head) && LANGUAGES.some((lb) => lines.slice(0, 10).some((l) => lb.statementTitle.test(l.text)));
  },

  parse(lines) {
    const labels = LANGUAGES.find((lb) => lines.slice(0, 10).some((l) => lb.statementTitle.test(l.text))) ?? EN;
    return parseWith(lines, labels);
  },
};

function parseWith(lines: TextLine[], labels: Labels): ParsedStatement[] {
  const statements: ParsedStatement[] = [];
  let st: ParsedStatement | null = null;
  let mode: 'none' | 'summary' | 'table' = 'none';
  let section = { name: '', imported: false };
  let cols: Columns | null = null;
  let page = 0;
  let footerReached = false;
  let current: RowDraft | null = null;

  const closeRow = () => {
    if (current && st) st.transactions.push(finishRow(current));
    current = null;
  };

  for (const line of lines) {
    if (line.page !== page) {
      page = line.page;
      footerReached = false;
      cols = null; // the header is printed again on every page
    }
    if (footerReached) continue;
    if (labels.footer.test(line.items[0].text)) {
      footerReached = true;
      continue;
    }

    const title = labels.statementTitle.exec(line.text);
    if (title) {
      if (!st || st.currency !== title[1]) {
        closeRow();
        st = newStatement(title[1]);
        statements.push(st);
        mode = 'none';
      }
      continue;
    }
    if (!st) continue;

    if (labels.balanceSummary.test(line.text)) {
      closeRow();
      mode = 'summary';
      continue;
    }

    const sec = labels.sectionTitle.exec(line.text);
    if (sec && line.items.length === 1) {
      closeRow();
      mode = 'table';
      section = { name: sec[1], imported: labels.importedSection.test(sec[1]) };
      if (section.imported) {
        st.periodFrom ??= parseDate(sec[2], labels);
        st.periodTo = parseDate(sec[3], labels) ?? st.periodTo;
      }
      continue;
    }

    // The holder's name: the first left-aligned line of letters under the page header, before the balance summary.
    if (mode === 'none') {
      const text = line.items[0].text.trim();
      if (!st.owner && line.items[0].x < 100 && /^[\p{L}][\p{L} .'-]+$/u.test(text) && text.includes(' ')) st.owner = text;
      continue;
    }

    if (mode === 'summary') {
      readSummaryLine(st, line, labels);
      continue;
    }
    if (mode !== 'table') continue;

    const header = readHeader(line, labels);
    if (header) {
      cols = header;
      continue;
    }
    if (!cols) continue;

    const first = line.items[0];
    const date = Math.abs(first.x - cols.dateX) <= NEAR ? parseDate(first.text, labels) : null;
    if (date) {
      closeRow();
      if (!section.imported) {
        const s = st.skipped.find((x) => x.section === section.name);
        if (s) s.rows++;
        else st.skipped.push({ section: section.name, rows: 1 });
        continue;
      }
      current = startRow(date, line.items.slice(1), cols);
      continue;
    }
    if (current) addDetail(current, line, cols);
  }
  closeRow();

  for (const s of statements) {
    s.reconciliation = reconcile(s);
    for (const tx of s.transactions) payerOf(tx, s.owner ?? null);
  }
  return statements;
}

/**
 * "Payment from X" is a bank payment in. From the holder it is their own money (a top-up from another of
 * their accounts). From anyone else it is money received (`other`): it can be income (a salary paid into
 * Revolut), but, being a bank payment, it never counts as someone paying the user back.
 */
export function payerOf(tx: ParsedTransaction, owner: string | null) {
  const payer = /^payment from (.+)$/i.exec(tx.description)?.[1]?.trim();
  if (!payer || tx.kind !== 'topup' || tx.amountMinor <= 0) return;
  tx.details.from ??= payer;
  if (owner && !sameName(payer, owner)) tx.kind = 'other';
}

function newStatement(currency: string): ParsedStatement {
  return {
    bank: 'Revolut',
    currency,
    owner: null,
    periodFrom: null,
    periodTo: null,
    summary: null,
    transactions: [],
    skipped: [],
    reconciliation: { ok: false, badRows: 0, totals: null, messages: [] },
  };
}

function readSummaryLine(st: ParsedStatement, line: TextLine, labels: Labels) {
  const amounts = line.items.map((i) => parseMoney(i.text)).filter((m) => m !== null);
  if (amounts.length !== 4) return;
  const isTotal = labels.total.test(line.items[0].text);
  if (st.summary && !isTotal) return; // keep the first product row until the Total row shows up
  const [openingMinor, outMinor, inMinor, closingMinor] = amounts.map((a) => a.minor);
  st.summary = { openingMinor, outMinor, inMinor, closingMinor };
}

function readHeader(line: TextLine, labels: Labels): Columns | null {
  const find = (re: RegExp) => line.items.find((i) => re.test(i.text));
  const date = find(labels.date);
  const desc = find(labels.description);
  const out = find(labels.moneyOut);
  const inn = find(labels.moneyIn);
  if (!date || !desc || !out || !inn) return null;
  const bal = find(labels.balance);
  return { dateX: date.x, descX: desc.x, outX: out.x, inX: inn.x, balanceRight: bal ? bal.right : null };
}

type Column = 'out' | 'in' | 'balance' | null;

function columnOf(item: TextItem, cols: Columns): Column {
  if (cols.balanceRight !== null && Math.abs(item.right - cols.balanceRight) <= NEAR) return 'balance';
  if (item.x >= cols.inX - NEAR) return 'in';
  if (item.x >= cols.outX - NEAR) return 'out';
  return null;
}

function startRow(date: string, items: TextItem[], cols: Columns): RowDraft {
  const desc: string[] = [];
  let out = 0;
  let inn = 0;
  let balance: number | null = null;
  for (const it of items) {
    const col = columnOf(it, cols);
    const money = col ? parseMoney(it.text) : null;
    if (!money) {
      desc.push(it.text);
      continue;
    }
    if (col === 'balance') balance = money.minor;
    else if (col === 'in') inn += money.minor;
    else out += money.minor;
  }
  return {
    hasCard: false,
    tx: {
      date,
      description: desc.join(' ').trim(),
      kind: 'other',
      amountMinor: inn - out,
      feeMinor: 0,
      balanceAfterMinor: balance,
      externalId: null,
      details: {},
      flag: null,
    },
  };
}

const DETAIL_RE = /^(Transaction Id|To|From|Reference|Card|Fee):\s*(.*)$/;

function addDetail(row: RowDraft, line: TextLine, cols: Columns) {
  const textItems = line.items.filter((i) => i.x < cols.outX - NEAR);
  const amountItems = line.items.filter((i) => i.x >= cols.outX - NEAR);
  const text = textItems.map((i) => i.text).join(' ');
  const amount = amountItems.length ? parseMoney(amountItems[0].text) : null;
  const d = row.tx.details;

  const m = DETAIL_RE.exec(text);
  if (m) {
    const value = m[2].trim();
    switch (m[1]) {
      case 'Transaction Id':
        row.tx.externalId = value;
        break;
      case 'To':
        d.to = value;
        break;
      case 'From':
        d.from = value;
        break;
      case 'Reference':
        d.reference = value;
        break;
      case 'Card':
        row.hasCard = true;
        d.cardLast4 = value.replace(/\D/g, '').slice(-4) || undefined;
        break;
      case 'Fee':
        row.tx.feeMinor = parseMoney(value)?.minor ?? 0;
        break;
    }
    return;
  }
  if (/^Revolut Rate/.test(text)) {
    d.rate = text;
    if (amount?.currency) d.original = { minor: amount.minor, currency: amount.currency };
    return;
  }
  // A line holding only an amount: what an exchange received.
  if (!text && amount?.currency && !d.original) d.original = { minor: amount.minor, currency: amount.currency };
}

function finishRow(row: RowDraft): ParsedTransaction {
  row.tx.kind = inferKind(row.tx.description, row.tx.amountMinor, row.hasCard);
  return row.tx;
}

/** The PDF has no type column; the kind comes from the wording of the description. */
export function inferKind(description: string, amountMinor: number, hasCard: boolean): TxKind {
  const d = description.toLowerCase();
  const out = amountMinor < 0;
  if (/\btop-?up\b/.test(d) || /^payment from /.test(d)) return 'topup';
  if (/^exchanged (to|from) /.test(d)) return 'exchange';
  if (/\b(pocket|savings|vault)\b/.test(d)) return 'internal';
  if (/cash withdrawal|^atm\b/.test(d)) return 'atm';
  if (/^transfer to /.test(d) || /^to /.test(d)) return out ? 'transfer_out' : 'transfer_in';
  if (/^transfer from /.test(d) || /^from /.test(d)) return out ? 'transfer_out' : 'transfer_in';
  if (!hasCard && /\b(plan fee|fee)\b/.test(d)) return 'fee';
  if (hasCard) return out ? 'card_payment' : 'refund';
  return 'other';
}

/** Checks the running balance row by row, then the totals against the Balance summary. */
export function reconcile(st: ParsedStatement): Reconciliation {
  const messages: string[] = [];
  let badRows = 0;
  let prev = st.summary?.openingMinor ?? null;
  let outMinor = 0;
  let inMinor = 0;
  for (const tx of st.transactions) {
    if (tx.amountMinor < 0) outMinor -= tx.amountMinor;
    else inMinor += tx.amountMinor;
    if (tx.balanceAfterMinor === null) {
      tx.flag = 'No balance printed on this row';
      badRows++;
      continue;
    }
    if (prev !== null && prev + tx.amountMinor !== tx.balanceAfterMinor) {
      tx.flag = `Balance should be ${((prev + tx.amountMinor) / 100).toFixed(2)}, statement says ${(tx.balanceAfterMinor / 100).toFixed(2)}`;
      badRows++;
    }
    prev = tx.balanceAfterMinor;
  }
  if (badRows) messages.push(`${badRows} row(s) don't follow from the previous balance.`);
  const s = st.summary;
  if (!s) {
    messages.push('No Balance summary found, so totals could not be checked.');
  } else {
    if (outMinor !== s.outMinor) messages.push(`Money out adds up to ${(outMinor / 100).toFixed(2)}, the summary says ${(s.outMinor / 100).toFixed(2)}.`);
    if (inMinor !== s.inMinor) messages.push(`Money in adds up to ${(inMinor / 100).toFixed(2)}, the summary says ${(s.inMinor / 100).toFixed(2)}.`);
    if (prev !== null && st.transactions.length && prev !== s.closingMinor) messages.push(`The last balance is ${(prev / 100).toFixed(2)}, the summary closing balance is ${(s.closingMinor / 100).toFixed(2)}.`);
  }
  return { ok: messages.length === 0, badRows, totals: { outMinor, inMinor }, messages };
}

export type { TxDetails };
