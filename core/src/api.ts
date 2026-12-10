import { z } from 'zod';
import { analytics, chartSlots, groupsList, loadState, merchantsList, transactionsList } from './analytics/queries';
import { incomeKeywords, setIncomeKeywords } from './analytics/income';
import { getSetting, setSetting, transaction } from './db';
import { baseCurrency, fillBaseAmounts, setBaseCurrency } from './fx/rates';
import { deleteImport, importFile, type ImportReport } from './import/importer';
import { TX_KINDS } from './import/types';
import { normalizeText } from './merchants/normalize';
import type { Session } from './session';
import { createManualGroup, GroupError, runDetection, setGroupStatus, windowDays } from './simplify/groups';
import { dismissOwnPair, ownTransfersCounted } from './transfers/ownTransfers';

/** A request the app can't carry out; its message is shown to the user. */
export class ApiError extends Error {}

export interface Range {
  from?: string;
  to?: string;
}

export interface TxQuery extends Range {
  categoryId?: number;
  merchantId?: number;
  kind?: string;
  q?: string;
  excluded?: 'only' | 'hide';
  counted?: 'only';
  income?: 'only';
  limit?: number;
  offset?: number;
}

/** A file the user dropped in: a statement, or their personal.json. */
export interface InputFile {
  name: string;
  bytes: Uint8Array;
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.number().int().positive();
const range = z.object({ from: date.optional(), to: date.optional() });
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const ids = (min: number, max: number) => z.array(id).min(min).max(max);
const sharePercent = z.number().int().min(1).max(100).nullable();
const txQuery = range.extend({
  categoryId: id.optional(),
  merchantId: id.optional(),
  kind: z.enum(TX_KINDS as [string, ...string[]]).optional(),
  q: z.string().max(200).optional(),
  excluded: z.enum(['only', 'hide']).optional(),
  counted: z.enum(['only']).optional(),
  income: z.enum(['only']).optional(),
  limit: z.number().int().min(1).max(5000).optional(),
  offset: z.number().int().min(0).optional(),
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new ApiError(r.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; '));
  return r.data;
}

/** Runs fn and turns database errors the user can cause into readable messages. */
function guard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof GroupError) throw new ApiError(err.message);
    if (/UNIQUE constraint/.test((err as Error).message)) throw new ApiError('That name is already used.');
    throw err;
  }
}

const isPersonalFile = (name: string) => /\.json$/i.test(name);

/**
 * Everything the pages ask for, against the tab's session. (This used to be a local HTTP server; now it
 * runs in the page itself, so statements never leave the browser.)
 */
export function createApi(session: Session) {
  const db = () => session.db;

  return {
    meta() {
      const state = loadState(db());
      const slots = chartSlots(state);
      const categories = state.categories.map((c) => ({ ...c, slot: slots[c.id] ?? null }));
      const currencies = (db().prepare('SELECT DISTINCT currency FROM transactions ORDER BY currency').all() as { currency: string }[]).map((r) => r.currency);
      const counts = db().prepare('SELECT COUNT(*) AS transactions, MIN(date) AS firstDate, MAX(date) AS lastDate FROM transactions').get() as object;
      return {
        categories,
        currencies,
        kinds: TX_KINDS,
        baseCurrency: baseCurrency(db()),
        roundTripWindowDays: windowDays(db()),
        netPersonTransfers: getSetting(db(), 'net_person_transfers') === '1',
        countOwnTransfers: ownTransfersCounted(db()),
        incomeKeywords: incomeKeywords(db()),
        personal: session.personalSummary(),
        ...counts,
      };
    },

    // --- imports ---------------------------------------------------------------

    /**
     * Imports statements, which starts the session over (everything before is dropped). A personal.json
     * among the files is applied first.
     */
    async importFiles(files: InputFile[]): Promise<{ reports: ImportReport[] }> {
      if (!files.length) throw new ApiError('No file received.');
      const reports: ImportReport[] = [];
      const empty = (filename: string, error: string | null): ImportReport => ({ filename, error, statements: [], roundTripsFound: 0, ownTransfersFound: 0, fx: null });
      const personal = files.filter((f) => isPersonalFile(f.name));
      for (const f of personal) {
        try {
          session.setPersonal(f.name, new TextDecoder().decode(f.bytes));
          reports.push(empty(f.name, null));
        } catch (err) {
          reports.push(empty(f.name, (err as Error).message));
        }
      }
      const statements = files.filter((f) => !isPersonalFile(f.name));
      if (!statements.length) return { reports };
      const fresh = session.restart();
      for (const f of statements) reports.push(await importFile(fresh, f.name, f.bytes, session.fetchFn));
      return { reports };
    },

    imports() {
      const rows = db()
        .prepare(
          `SELECT i.id, i.filename, i.bank, i.currency, i.period_from AS periodFrom, i.period_to AS periodTo, i.reconciled, i.report, i.imported_at AS importedAt,
                  i.out_total_minor AS outTotalMinor, i.in_total_minor AS inTotalMinor, (SELECT COUNT(*) FROM transactions t WHERE t.import_id = i.id) AS transactions
           FROM imports i ORDER BY i.imported_at DESC`,
        )
        .all() as { report: string; reconciled: number }[];
      return rows.map((r) => ({ ...r, reconciled: r.reconciled === 1, report: JSON.parse(r.report) }));
    },

    deleteImport(importId: number) {
      if (!deleteImport(db(), importId)) throw new ApiError('Import not found.');
      return { ok: true };
    },

    // --- personal rules ----------------------------------------------------------

    loadPersonal(file: InputFile) {
      try {
        session.setPersonal(file.name, new TextDecoder().decode(file.bytes));
      } catch (err) {
        throw new ApiError((err as Error).message);
      }
      return { ok: true };
    },

    clearPersonal() {
      session.clearPersonal();
      return { ok: true };
    },

    // --- analytics and transactions ---------------------------------------------

    analytics(r: Range) {
      const { from, to } = parse(range, r);
      return analytics(loadState(db()), from, to);
    },

    transactions(q: TxQuery) {
      return transactionsList(loadState(db()), parse(txQuery, q));
    },

    patchTransaction(txId: number, body: { categoryOverrideId?: number | null; excludedOverride?: 0 | 1 | null; sharePercent?: number | null }) {
      const sets: string[] = [];
      const args: (number | null)[] = [];
      if (body.categoryOverrideId !== undefined) sets.push('category_override_id = ?'), args.push(body.categoryOverrideId);
      if (body.excludedOverride !== undefined) sets.push('excluded_override = ?'), args.push(body.excludedOverride);
      if (body.sharePercent !== undefined) {
        const pct = parse(sharePercent, body.sharePercent);
        sets.push('share_percent = ?'), args.push(pct === 100 ? null : pct);
      }
      if (!sets.length) throw new ApiError('Nothing to change.');
      const r = db().prepare(`UPDATE transactions SET ${sets.join(', ')} WHERE id = ?`).run(...args, txId);
      if (!r.changes) throw new ApiError('Transaction not found.');
      return { ok: true };
    },

    /** Splits (or un-splits) several transactions at once, e.g. everything from a shared trip. */
    shareTransactions(transactionIds: number[], pct: number | null) {
      parse(ids(1, 1000), transactionIds);
      const value = parse(sharePercent, pct) === 100 ? null : pct;
      const update = db().prepare('UPDATE transactions SET share_percent = ? WHERE id = ?');
      const changed = transaction(db(), () => transactionIds.reduce((n, t) => n + update.run(value, t).changes, 0));
      return { ok: true, changed };
    },

    /** Marks transactions as income (true), not income (false), or back to their payer's choice (null). */
    setIncome(transactionIds: number[], income: boolean | null) {
      parse(ids(1, 1000), transactionIds);
      const value = income === null ? null : income ? 1 : 0;
      const update = db().prepare('UPDATE transactions SET income_override = ? WHERE id = ?');
      const changed = transaction(db(), () => transactionIds.reduce((n, t) => n + update.run(value, t).changes, 0));
      return { ok: true, changed };
    },

    /** "Not a move between my accounts": both sides are ordinary rows again and are not paired again. */
    dismissOwnPair(txId: number) {
      if (!dismissOwnPair(db(), txId)) throw new ApiError('This transaction is not paired.');
      return { ok: true, roundTripsFound: runDetection(db()) };
    },

    // --- destinations -------------------------------------------------------------

    merchants(r: Range) {
      const { from, to } = parse(range, r);
      return merchantsList(loadState(db()), from, to);
    },

    patchMerchant(merchantId: number, body: { categoryId?: number | null; excluded?: boolean; displayName?: string; ownAccount?: boolean; income?: boolean | null }) {
      const sets: string[] = [];
      const args: (string | number | null)[] = [];
      if (body.categoryId !== undefined) sets.push('category_id = ?'), args.push(body.categoryId);
      if (body.excluded !== undefined) sets.push('excluded = ?'), args.push(body.excluded ? 1 : 0);
      if (body.displayName !== undefined) sets.push('display_name = ?'), args.push(parse(z.string().trim().min(1).max(120), body.displayName));
      if (body.ownAccount !== undefined) sets.push('own_account = ?'), args.push(body.ownAccount ? 1 : 0);
      if (body.income !== undefined) sets.push('income = ?'), args.push(body.income === null ? null : body.income ? 1 : 0);
      if (!sets.length) throw new ApiError('Nothing to change.');
      const r = db().prepare(`UPDATE merchants SET ${sets.join(', ')} WHERE id = ?`).run(...args, merchantId);
      if (!r.changes) throw new ApiError('Destination not found.');
      return { ok: true };
    },

    /** Moves the sources' transactions into the target; later imports of the sources land there too (aliases). */
    mergeMerchants(targetId: number, sourceIds: number[]) {
      parse(ids(1, 200), sourceIds);
      const d = db();
      if (!d.prepare('SELECT 1 FROM merchants WHERE id = ?').get(targetId)) throw new ApiError('Destination not found.');
      transaction(d, () => {
        for (const s of sourceIds.filter((x) => x !== targetId)) {
          const m = d.prepare('SELECT key FROM merchants WHERE id = ?').get(s) as { key: string } | undefined;
          if (!m) continue;
          d.prepare('UPDATE transactions SET merchant_id = ? WHERE merchant_id = ?').run(targetId, s);
          d.prepare('UPDATE merchant_aliases SET merchant_id = ? WHERE merchant_id = ?').run(targetId, s);
          d.prepare('INSERT OR REPLACE INTO merchant_aliases(key, merchant_id) VALUES (?, ?)').run(m.key, targetId);
          d.prepare('DELETE FROM merchants WHERE id = ?').run(s);
        }
      });
      return { ok: true, roundTripsFound: runDetection(d) };
    },

    // --- round trips ---------------------------------------------------------------

    groups() {
      return groupsList(loadState(db()));
    },

    createGroup(transactionIds: number[]) {
      parse(ids(2, 100), transactionIds);
      return { id: guard(() => createManualGroup(db(), transactionIds)) };
    },

    undoGroup(groupId: number) {
      if (!setGroupStatus(db(), groupId, 'dismissed')) throw new ApiError('Group not found.');
      return { ok: true };
    },

    restoreGroup(groupId: number) {
      if (!setGroupStatus(db(), groupId, 'active')) throw new ApiError('Group not found.');
      return { ok: true };
    },

    // --- categories and rules ----------------------------------------------------------

    addCategory(name: string, c: string) {
      const n = parse(z.string().trim().min(1).max(60), name);
      parse(color, c);
      const sort = (db().prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM categories').get() as { s: number }).s;
      return { id: guard(() => db().prepare('INSERT INTO categories(name, color, sort) VALUES (?, ?, ?)').run(n, c, sort).lastInsertRowid) };
    },

    patchCategory(catId: number, body: { name?: string; color?: string }) {
      const name = body.name === undefined ? null : parse(z.string().trim().min(1).max(60), body.name);
      if (body.color !== undefined) parse(color, body.color);
      const r = guard(() => db().prepare('UPDATE categories SET name = COALESCE(?, name), color = COALESCE(?, color) WHERE id = ?').run(name, body.color ?? null, catId));
      if (!r.changes) throw new ApiError('Category not found.');
      return { ok: true };
    },

    deleteCategory(catId: number) {
      const cat = db().prepare('SELECT slug FROM categories WHERE id = ?').get(catId) as { slug: string | null } | undefined;
      if (!cat) throw new ApiError('Category not found.');
      if (cat.slug === 'uncategorized') throw new ApiError('Uncategorized can’t be deleted.');
      db().prepare('DELETE FROM categories WHERE id = ?').run(catId);
      return { ok: true };
    },

    rules() {
      return db().prepare('SELECT r.id, r.pattern, r.category_id AS categoryId, r.source FROM category_rules r ORDER BY r.source DESC, r.pattern').all();
    },

    addRule(pattern: string, categoryId: number) {
      const p = parse(z.string().trim().min(2).max(80), pattern);
      const r = db()
        .prepare("INSERT INTO category_rules(pattern, category_id, source) VALUES (?, ?, 'user') ON CONFLICT(pattern, source) DO UPDATE SET category_id = excluded.category_id")
        .run(normalizeText(p), categoryId);
      return { id: r.lastInsertRowid };
    },

    deleteRule(ruleId: number) {
      const r = db().prepare("DELETE FROM category_rules WHERE id = ? AND source = 'user'").run(ruleId);
      if (!r.changes) throw new ApiError('Rule not found (built-in rules can’t be deleted).');
      return { ok: true };
    },

    // --- settings and exchange rates ----------------------------------------------------

    async saveSettings(body: { baseCurrency?: string; roundTripWindowDays?: number; netPersonTransfers?: boolean; countOwnTransfers?: boolean; incomeKeywords?: string[] }) {
      const b = parse(
        z.object({
          baseCurrency: z.string().regex(/^[A-Z]{3}$/).optional(),
          roundTripWindowDays: z.number().int().min(0).max(31).optional(),
          /** Money received from people counts as paid back (subtracted from spending). */
          netPersonTransfers: z.boolean().optional(),
          /** Moves between the user's own accounts count like any other row (on), or are left out on both ends (off). */
          countOwnTransfers: z.boolean().optional(),
          /** Words that mark money in as income (e.g. "salary", or an employer's name). */
          incomeKeywords: z.array(z.string().trim().max(60)).max(50).optional(),
        }),
        body,
      );
      const d = db();
      if (b.netPersonTransfers !== undefined) setSetting(d, 'net_person_transfers', b.netPersonTransfers ? '1' : '0');
      if (b.countOwnTransfers !== undefined) setSetting(d, 'count_own_transfers', b.countOwnTransfers ? '1' : '0');
      if (b.incomeKeywords !== undefined) setIncomeKeywords(d, b.incomeKeywords);
      let fx = null;
      let roundTripsFound = 0;
      if (b.roundTripWindowDays !== undefined) {
        setSetting(d, 'round_trip_window_days', String(b.roundTripWindowDays));
        roundTripsFound = runDetection(d);
      }
      if (b.baseCurrency && b.baseCurrency !== getSetting(d, 'base_currency')) fx = await setBaseCurrency(d, b.baseCurrency, session.fetchFn);
      return { ok: true, fx, roundTripsFound };
    },

    refreshFx() {
      return fillBaseAmounts(db(), session.fetchFn);
    },
  };
}

export type Api = ReturnType<typeof createApi>;
