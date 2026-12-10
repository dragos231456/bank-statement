import type { Analytics, Group, ImportReport, ImportRow, Merchant, Meta, Rule, Transaction } from './types';

export class ApiError extends Error {}

/**
 * This tab's session. Kept in memory only, so closing or reloading the tab starts a new one; the server
 * deletes a session's data when its live connection closes. Nothing about it is stored in the browser.
 */
const SESSION = crypto.randomUUID();

/** Opens the live connection that keeps this tab's session alive, and ends the session as the page goes away. */
export function startSession() {
  new EventSource(`/api/session/${SESSION}/live`);
  window.addEventListener('pagehide', () => {
    navigator.sendBeacon(`/api/session/${SESSION}/end`, new Blob(['{}'], { type: 'application/json' }));
  });
  // A page brought back from the back/forward cache had its session ended: start clean.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) location.reload();
  });
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'x-session': SESSION };
  const init: RequestInit = { method, headers, cache: 'no-store' };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    headers['content-type'] = 'application/json';
  }
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((data as { error?: string }).error ?? `Request failed (${res.status})`);
  return data as T;
}

const qs = (params: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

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

export const api = {
  meta: () => request<Meta>('GET', '/api/meta'),
  analytics: (r: Range) => request<Analytics>('GET', `/api/analytics${qs({ ...r })}`),
  transactions: (q: TxQuery) => request<{ total: number; rows: Transaction[] }>('GET', `/api/transactions${qs({ ...q })}`),
  patchTransaction: (id: number, body: { categoryOverrideId?: number | null; excludedOverride?: 0 | 1 | null; sharePercent?: number | null }) =>
    request('PATCH', `/api/transactions/${id}`, body),
  /** Sets the user's share (1-100) of several transactions; null removes the split. */
  shareTransactions: (transactionIds: number[], sharePercent: number | null) => request('POST', '/api/transactions/share', { transactionIds, sharePercent }),
  /** Income (true), not income (false), or back to the payer's choice (null). */
  setIncome: (transactionIds: number[], income: boolean | null) => request('POST', '/api/transactions/income', { transactionIds, income }),
  /** "Not a move between my accounts": both sides count again. */
  dismissOwnPair: (id: number) => request<{ roundTripsFound: number }>('DELETE', `/api/transactions/${id}/own-pair`),
  merchants: (r: Range) => request<Merchant[]>('GET', `/api/merchants${qs({ ...r })}`),
  patchMerchant: (id: number, body: { categoryId?: number | null; excluded?: boolean; displayName?: string; ownAccount?: boolean; income?: boolean | null }) => request('PATCH', `/api/merchants/${id}`, body),
  mergeMerchants: (targetId: number, sourceIds: number[]) => request<{ roundTripsFound: number }>('POST', '/api/merchants/merge', { targetId, sourceIds }),
  groups: () => request<Group[]>('GET', '/api/groups'),
  createGroup: (transactionIds: number[]) => request<{ id: number }>('POST', '/api/groups', { transactionIds }),
  undoGroup: (id: number) => request('DELETE', `/api/groups/${id}`),
  restoreGroup: (id: number) => request('POST', `/api/groups/${id}/restore`),
  imports: () => request<ImportRow[]>('GET', '/api/imports'),
  upload: (files: File[]) => {
    const form = new FormData();
    for (const f of files) form.append('file', f, f.name);
    return request<{ reports: ImportReport[] }>('POST', '/api/imports', form);
  },
  deleteImport: (id: number) => request('DELETE', `/api/imports/${id}`),
  addCategory: (name: string, color: string) => request<{ id: number }>('POST', '/api/categories', { name, color }),
  patchCategory: (id: number, body: { name?: string }) => request('PATCH', `/api/categories/${id}`, body),
  deleteCategory: (id: number) => request('DELETE', `/api/categories/${id}`),
  rules: () => request<Rule[]>('GET', '/api/rules'),
  addRule: (pattern: string, categoryId: number) => request('POST', '/api/rules', { pattern, categoryId }),
  deleteRule: (id: number) => request('DELETE', `/api/rules/${id}`),
  saveSettings: (body: { baseCurrency?: string; roundTripWindowDays?: number; netPersonTransfers?: boolean; incomeKeywords?: string[] }) => request<{ roundTripsFound: number }>('PUT', '/api/settings', body),
  refreshFx: () => request<{ converted: number; missing: number; error: string | null }>('POST', '/api/fx/refresh'),
};
