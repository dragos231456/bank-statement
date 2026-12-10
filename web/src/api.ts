import { ApiError, createApi, initSqlite, Session, setPdfWorker, type Range, type TxQuery } from '@spend/core';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import sqliteWasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import type { Analytics, Group, ImportReport, ImportRow, Merchant, Meta, Rule, Transaction } from './types';

export { ApiError };
export type { Range, TxQuery };

/**
 * Everything runs in this tab: the statements are read here, kept in a SQLite database in the tab's
 * memory, and never sent anywhere (the only network request is for exchange rates: dates and currency
 * codes). Closing or reloading the tab ends the session and its data with it.
 */
setPdfWorker(pdfWorkerUrl);

const ready = (async () => {
  await initSqlite(sqliteWasmUrl);
  const session = new Session();
  window.addEventListener('pagehide', () => session.end());
  return createApi(session);
})();

// A page brought back from the back/forward cache had its session ended: start clean.
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload();
});

type Core = Awaited<typeof ready>;

/** Calls into the session like a request: always asynchronous, errors as ApiError with a message for the user. */
async function call<T>(fn: (api: Core) => unknown): Promise<T> {
  const api = await ready;
  try {
    return (await fn(api)) as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    console.error(err);
    throw new ApiError((err as Error).message || 'Something went wrong.');
  }
}

const read = async (files: File[]) => Promise.all(files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));

export const api = {
  meta: () => call<Meta>((a) => a.meta()),
  analytics: (r: Range) => call<Analytics>((a) => a.analytics(r)),
  transactions: (q: TxQuery) => call<{ total: number; rows: Transaction[] }>((a) => a.transactions(q)),
  patchTransaction: (id: number, body: { categoryOverrideId?: number | null; excludedOverride?: 0 | 1 | null; sharePercent?: number | null }) =>
    call((a) => a.patchTransaction(id, body)),
  /** Sets the user's share (1-100) of several transactions; null removes the split. */
  shareTransactions: (transactionIds: number[], sharePercent: number | null) => call((a) => a.shareTransactions(transactionIds, sharePercent)),
  /** Income (true), not income (false), or back to the payer's choice (null). */
  setIncome: (transactionIds: number[], income: boolean | null) => call((a) => a.setIncome(transactionIds, income)),
  /** "Not a move between my accounts": both sides are ordinary rows again. */
  dismissOwnPair: (id: number) => call<{ roundTripsFound: number }>((a) => a.dismissOwnPair(id)),
  merchants: (r: Range) => call<Merchant[]>((a) => a.merchants(r)),
  patchMerchant: (id: number, body: { categoryId?: number | null; excluded?: boolean; displayName?: string; ownAccount?: boolean; income?: boolean | null }) =>
    call((a) => a.patchMerchant(id, body)),
  mergeMerchants: (targetId: number, sourceIds: number[]) => call<{ roundTripsFound: number }>((a) => a.mergeMerchants(targetId, sourceIds)),
  groups: () => call<Group[]>((a) => a.groups()),
  createGroup: (transactionIds: number[]) => call<{ id: number }>((a) => a.createGroup(transactionIds)),
  undoGroup: (id: number) => call((a) => a.undoGroup(id)),
  restoreGroup: (id: number) => call((a) => a.restoreGroup(id)),
  imports: () => call<ImportRow[]>((a) => a.imports()),
  /** Statements (and optionally a personal.json): starts the session over. */
  upload: (files: File[]) => call<{ reports: ImportReport[] }>(async (a) => a.importFiles(await read(files))),
  deleteImport: (id: number) => call((a) => a.deleteImport(id)),
  /** Loads a personal.json into this tab (it applies to the data already imported and to later imports). */
  loadPersonal: (file: File) => call(async (a) => a.loadPersonal((await read([file]))[0])),
  clearPersonal: () => call((a) => a.clearPersonal()),
  addCategory: (name: string, color: string) => call<{ id: number }>((a) => a.addCategory(name, color)),
  patchCategory: (id: number, body: { name?: string }) => call((a) => a.patchCategory(id, body)),
  deleteCategory: (id: number) => call((a) => a.deleteCategory(id)),
  rules: () => call<Rule[]>((a) => a.rules()),
  addRule: (pattern: string, categoryId: number) => call((a) => a.addRule(pattern, categoryId)),
  deleteRule: (id: number) => call((a) => a.deleteRule(id)),
  saveSettings: (body: { baseCurrency?: string; roundTripWindowDays?: number; netPersonTransfers?: boolean; countOwnTransfers?: boolean; incomeKeywords?: string[] }) =>
    call<{ roundTripsFound: number }>((a) => a.saveSettings(body)),
  refreshFx: () => call<{ converted: number; missing: number; error: string | null }>((a) => a.refreshFx()),
};
