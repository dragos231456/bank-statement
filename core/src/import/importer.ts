import type { Db } from '../db';
import { getSetting, setSetting, transaction } from '../db';
import { fillBaseAmounts, type FxResult } from '../fx/rates';
import { destinationOf, nameWords, normalizeText } from '../merchants/normalize';
import { decodeText, parseCsv } from './csv';
import { genericCsv } from './genericCsv';
import { type CsvParser, revolutCsv } from './revolutCsv';
import { runDetection } from '../simplify/groups';
import { runOwnTransferDetection } from '../transfers/ownTransfers';
import { nameMatcher, personalOf } from '../personal';
import { georgePdf } from './georgePdf';
import { pdfToLines } from './pdfText';
import { revolutPdf } from './revolutPdf';
import type { ParsedStatement, ParsedTransaction, Reconciliation, StatementParser } from './types';

const PARSERS: StatementParser[] = [revolutPdf, georgePdf];
/** Tried in order: a bank's own export first, then any CSV whose columns can be named. */
const CSV_PARSERS: CsvParser[] = [revolutCsv, genericCsv];

/** A PDF statement or a CSV export, told apart by content (a PDF starts with "%PDF"). */
export async function importFile(db: Db, filename: string, bytes: Uint8Array, fetchFn: typeof fetch = fetch): Promise<ImportReport> {
  const isPdf = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
  if (isPdf) return importPdf(db, filename, bytes, fetchFn);
  if (/\.(xlsx?|ods)$/i.test(filename)) {
    return { filename, error: 'Excel files can’t be read: save the sheet as CSV (File → Save as → CSV) and import that.', statements: [], roundTripsFound: 0, ownTransfersFound: 0, fx: null };
  }
  return importCsv(db, filename, bytes, fetchFn);
}

export async function importCsv(db: Db, filename: string, bytes: Uint8Array, fetchFn: typeof fetch = fetch): Promise<ImportReport> {
  const report: ImportReport = { filename, error: null, statements: [], roundTripsFound: 0, ownTransfersFound: 0, fx: null };
  const sha256 = await sha256Hex(bytes);
  let statements: ParsedStatement[];
  try {
    const rows = parseCsv(decodeText(bytes));
    const parser = CSV_PARSERS.find((p) => p.detect(rows));
    if (!parser) {
      report.error = 'This file is not a PDF statement, and no date and amount columns were found in it as a CSV. The first row (or one near the top) must name the columns, e.g. Date, Description, Amount, Currency.';
      return report;
    }
    statements = parser.parse(rows, { baseCurrency: getSetting(db, 'base_currency') });
  } catch (err) {
    report.error = `Could not read the CSV: ${(err as Error).message}`;
    return report;
  }
  statements = statements.filter((st) => st.transactions.length);
  if (!statements.length) {
    report.error = 'No transactions found in this file.';
    return report;
  }
  return importParsed(db, filename, sha256, statements, fetchFn);
}

export interface StatementReport {
  importId: number | null;
  bank: string;
  currency: string;
  periodFrom: string | null;
  periodTo: string | null;
  added: number;
  duplicates: number;
  skipped: { section: string; rows: number }[];
  reconciliation: Reconciliation;
  flagged: { date: string; description: string; flag: string }[];
  /** Set when this statement was already imported from the same file. */
  alreadyImported: boolean;
}

export interface ImportReport {
  filename: string;
  error: string | null;
  statements: StatementReport[];
  roundTripsFound: number;
  /** Moves between the user's own imported accounts found (both sides ignored). */
  ownTransfersFound: number;
  fx: FxResult | null;
}

export async function importPdf(db: Db, filename: string, bytes: Uint8Array, fetchFn: typeof fetch = fetch): Promise<ImportReport> {
  const report: ImportReport = { filename, error: null, statements: [], roundTripsFound: 0, ownTransfersFound: 0, fx: null };
  // Hash first: pdfjs takes over (detaches) the buffer it is given.
  const sha256 = await sha256Hex(bytes);
  let statements: ParsedStatement[];
  try {
    const lines = await pdfToLines(bytes);
    const parser = PARSERS.find((p) => p.detect(lines));
    if (!parser) {
      report.error = 'This PDF does not look like a Revolut or BCR (George) statement. Most banks also export a CSV, which can be imported.';
      return report;
    }
    statements = parser.parse(lines);
  } catch (err) {
    report.error = `Could not read the PDF: ${(err as Error).message}`;
    return report;
  }
  if (!statements.length) {
    report.error = 'No statement found in this PDF.';
    return report;
  }
  return importParsed(db, filename, sha256, statements, fetchFn);
}

/** Stores parsed statements, then finds round trips and converts currencies. */
export async function importParsed(db: Db, filename: string, sha256: string, statements: ParsedStatement[], fetchFn: typeof fetch = fetch): Promise<ImportReport> {
  const report: ImportReport = { filename, error: null, statements: [], roundTripsFound: 0, ownTransfersFound: 0, fx: null };
  // The main currency, if none yet: that of the statement with the most rows (a multi-currency file may start with an empty one).
  const busiest = [...statements].sort((a, b) => b.transactions.length - a.transactions.length)[0];
  if (!getSetting(db, 'base_currency') && busiest?.transactions.length) setSetting(db, 'base_currency', busiest.currency);
  for (const st of statements) report.statements.push(saveStatement(db, filename, sha256, st));
  report.ownTransfersFound = runOwnTransferDetection(db);
  report.roundTripsFound = runDetection(db);
  report.fx = await fillBaseAmounts(db, fetchFn);
  return report;
}

export function fingerprint(currency: string, tx: ParsedTransaction): string {
  if (tx.externalId) return `${currency}:id:${tx.externalId}`;
  const raw = [currency, tx.date, tx.description, tx.amountMinor, tx.balanceAfterMinor ?? ''].join('|') + (tx.occurrence ? `#${tx.occurrence}` : '');
  // The row itself is the key (it stays in the session's memory, like the row).
  return `${currency}:row:${raw}`;
}

/** The file's hash, so the same file isn't imported twice (Web Crypto: the same in the browser and in Node). */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function saveStatement(db: Db, filename: string, sha256: string, st: ParsedStatement): StatementReport {
  const report: StatementReport = {
    importId: null,
    bank: st.bank,
    currency: st.currency,
    periodFrom: st.periodFrom,
    periodTo: st.periodTo,
    added: 0,
    duplicates: 0,
    skipped: st.skipped,
    reconciliation: st.reconciliation,
    flagged: st.transactions.filter((t) => t.flag).map((t) => ({ date: t.date, description: t.description, flag: t.flag! })),
    alreadyImported: false,
  };
  const existing = db.prepare('SELECT id FROM imports WHERE sha256 = ? AND currency = ?').get(sha256, st.currency) as { id: number } | undefined;
  if (existing) {
    report.alreadyImported = true;
    report.importId = existing.id;
    report.duplicates = st.transactions.length;
    return report;
  }

  transaction(db, () => {
    const s = st.summary;
    const importId = Number(
      db
        .prepare(
          `INSERT INTO imports(filename, sha256, bank, currency, owner, period_from, period_to, opening_minor, closing_minor, out_total_minor, in_total_minor, reconciled, report, imported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)`,
        )
        .run(filename, sha256, st.bank, st.currency, st.owner ?? null, st.periodFrom, st.periodTo, s?.openingMinor ?? null, s?.closingMinor ?? null, s?.outMinor ?? null, s?.inMinor ?? null, st.reconciliation.ok ? 1 : 0, new Date().toISOString())
        .lastInsertRowid,
    );
    report.importId = importId;

    const sameRow = sameRowFinder(db, st.currency, importId);
    const known = db.prepare('SELECT 1 FROM transactions WHERE fingerprint = ?');
    const insertTx = db.prepare(
      `INSERT OR IGNORE INTO transactions(import_id, fingerprint, date, description, kind, amount_minor, currency, fee_minor, balance_after_minor, details, flag, merchant_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const tx of st.transactions) {
      const fp = fingerprint(st.currency, tx);
      // The same row from another kind of file (a CSV export of a month imported as PDF) has another fingerprint.
      if (!known.get(fp) && sameRow(tx)) {
        report.duplicates++;
        continue;
      }
      const merchantId = resolveMerchant(db, tx);
      const r = insertTx.run(importId, fp, tx.date, tx.description, tx.kind, tx.amountMinor, st.currency, tx.feeMinor, tx.balanceAfterMinor, JSON.stringify(tx.details), tx.flag, merchantId);
      if (r.changes) report.added++;
      else report.duplicates++;
    }
    db.prepare('UPDATE imports SET report = ? WHERE id = ?').run(JSON.stringify(report), importId);
  });
  return report;
}

/**
 * Finds a row already stored from another file that is this one: same currency and amount, and the same
 * balance after it (within 3 days, as files date a payment by start or completion), or, when either has
 * no balance, the same day and a word in common. Each stored row matches at most once.
 */
function sameRowFinder(db: Db, currency: string, importId: number) {
  const used = new Set<number>();
  const candidates = db.prepare(
    `SELECT id, date, description, details, balance_after_minor AS balance FROM transactions
     WHERE currency = ? AND amount_minor = ? AND date BETWEEN ? AND ? AND import_id <> ? ORDER BY date`,
  );
  const words = (text: string) => new Set(normalizeText(text).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP_WORDS.has(w)));
  return (tx: ParsedTransaction): boolean => {
    const rows = candidates.all(currency, tx.amountMinor, shiftDay(tx.date, -3), shiftDay(tx.date, 3), importId) as { id: number; date: string; description: string; details: string; balance: number | null }[];
    const mine = words(`${tx.description} ${tx.details.to ?? ''} ${tx.details.from ?? ''}`);
    const hit = rows.find((r) => {
      if (used.has(r.id)) return false;
      if (r.balance !== null && tx.balanceAfterMinor !== null) return r.balance === tx.balanceAfterMinor;
      if (r.date !== tx.date) return false;
      const d = JSON.parse(r.details) as ParsedTransaction['details'];
      return [...words(`${r.description} ${d.to ?? ''} ${d.from ?? ''}`)].some((w) => mine.has(w));
    });
    if (hit) used.add(hit.id);
    return hit !== undefined;
  };
}

const STOP_WORDS = new Set(['transfer', 'from', 'the', 'and', 'payment', 'plata', 'card', 'catre', 'pentru']);

function shiftDay(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Finds the destination through its key or an alias left by a merge, creating it the first time. */
export function resolveMerchant(db: Db, tx: Pick<ParsedTransaction, 'description' | 'kind' | 'details'>): number {
  const dest = destinationOf(tx.description, tx.kind, tx.details);
  const alias = db.prepare('SELECT merchant_id AS id FROM merchant_aliases WHERE key = ?').get(dest.key) as { id: number } | undefined;
  if (alias) return alias.id;
  const found = db.prepare('SELECT id FROM merchants WHERE key = ?').get(dest.key) as { id: number } | undefined;
  if (found) return found.id;
  if (dest.key.startsWith('person:')) {
    // Banks print names differently ("IONESCU M MARIA-ELENA" at BCR, "MARIA-ELENA IONESCU" at Revolut): same person, same destination.
    const words = nameWords(dest.key.slice('person:'.length));
    const people = db
      .prepare("SELECT key, merchant_id AS id FROM merchant_aliases WHERE key LIKE 'person:%' UNION ALL SELECT key, id FROM merchants WHERE key LIKE 'person:%'")
      .all() as { key: string; id: number }[];
    const same = people.find((p) => nameWords(p.key.slice('person:'.length)) === words);
    if (same && words) return same.id;
  }
  // A new destination starts with the user's personal rules (personal.json); the user can still change it.
  const p = personalOf(db);
  const own = nameMatcher(p.ownAccounts)(dest.key);
  return Number(
    db
      .prepare('INSERT INTO merchants(key, display_name, own_account, excluded, income) VALUES (?, ?, ?, ?, ?)')
      .run(dest.key, dest.displayName, own ? 1 : 0, nameMatcher(p.exclude)(dest.key) ? 1 : 0, nameMatcher(p.incomeSources)(dest.key) ? 1 : null).lastInsertRowid,
  );
}

/** Removes an import, its transactions, and every round-trip group that included one of them. */
export function deleteImport(db: Db, importId: number): boolean {
  return transaction(db, () => {
    db.prepare(
      `DELETE FROM offset_groups WHERE id IN (
         SELECT m.group_id FROM offset_members m JOIN transactions t ON t.id = m.transaction_id WHERE t.import_id = ?)`,
    ).run(importId);
    db.prepare('DELETE FROM transactions WHERE import_id = ?').run(importId);
    return db.prepare('DELETE FROM imports WHERE id = ?').run(importId).changes > 0;
  });
}
