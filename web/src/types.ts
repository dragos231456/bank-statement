// Mirrors the server payloads (server/src/analytics/queries.ts, server/src/index.ts). Keep in sync.

export type TxKind = 'card_payment' | 'transfer_out' | 'transfer_in' | 'topup' | 'exchange' | 'internal' | 'atm' | 'fee' | 'refund' | 'other';

export interface Category {
  id: number;
  slug: string | null;
  name: string;
  color: string;
  sort: number;
  /** Chart color slot 1-7 by all-time spending; null = gray / "Other". */
  slot: number | null;
}

export interface Meta {
  categories: Category[];
  currencies: string[];
  kinds: TxKind[];
  baseCurrency: string | null;
  roundTripWindowDays: number;
  /** Global switch: money received from people is subtracted from spending. */
  netPersonTransfers: boolean;
  /** Moves between the user's own accounts count like any row (true) or are left out on both ends. */
  countOwnTransfers: boolean;
  /** Words that mark money received as income (e.g. "salary"). */
  incomeKeywords: string[];
  /** The user's own rules (a personal.json they loaded in this tab), applied to every import after. */
  personal: { found: boolean; fileName: string | null; error: string | null; categoryWords: number; incomeSources: string[]; ownAccounts: string[]; exclude: string[] };
  transactions: number;
  firstDate: string | null;
  lastDate: string | null;
}

export interface Analytics {
  baseCurrency: string | null;
  from: string | null;
  to: string | null;
  dataRange: { from: string; to: string } | null;
  totalMinor: number;
  count: number;
  excludedTotalMinor: number;
  netPersonTransfers: boolean;
  /** Money people sent back, already subtracted from the total. */
  paidBackMinor: number;
  previous: { from: string; to: string; totalMinor: number } | null;
  byCategory: { categoryId: number; name: string; color: string; totalMinor: number; count: number }[];
  byMerchant: { merchantId: number; name: string; categoryId: number; totalMinor: number; count: number }[];
  byMonth: { month: string; totalMinor: number; byCategory: Record<string, number> }[];
  largest: { transactionId: number; date: string; description: string; merchantId: number; merchant: string; categoryId: number; amountMinor: number; groupId: number | null }[];
  exchanges: { currency: string; outMinor: number; statementImported: boolean }[];
  missingRate: number;
  /** Money received from income sources (salary), separate from spending. */
  income: {
    totalMinor: number;
    count: number;
    missingRate: number;
    bySource: { merchantId: number; name: string; totalMinor: number; count: number }[];
    byMonth: { month: string; totalMinor: number }[];
    /** Everyone who sent money in the period, to choose what is income. */
    payers: { merchantId: number; name: string; totalMinor: number; count: number; months: number; incomeCount: number; choice: boolean | null }[];
  };
}

export interface TxDetails {
  to?: string;
  from?: string;
  reference?: string;
  cardLast4?: string;
  original?: { minor: number; currency: string };
  rate?: string;
}

export interface Transaction {
  id: number;
  importId: number;
  date: string;
  description: string;
  kind: TxKind;
  amountMinor: number;
  currency: string;
  baseAmountMinor: number | null;
  feeMinor: number;
  details: TxDetails;
  flag: string | null;
  merchantId: number;
  merchant: string;
  categoryId: number;
  autoCategoryId: number;
  categoryOverrideId: number | null;
  excluded: boolean;
  excludedOverride: 0 | 1 | null;
  /** The user's share of a split payment (1-100); null = all of it. */
  sharePercent: number | null;
  group: { id: number; status: 'active' | 'dismissed'; source: 'auto' | 'manual' } | null;
  countedMinor: number | null;
  /** Money received from an income source (salary). */
  income: boolean;
  /** The transaction's own income choice; null follows the payer. */
  incomeOverride: 0 | 1 | null;
  /** Money received that could be income. */
  canBeIncome: boolean;
  /** A move between the user's own accounts: the other side's account (pairId null when the destination is marked as an own account). */
  /** A move between the user's own accounts; `counted` unless the switch is off or the destination is marked as their account. */
  ownTransfer: { pairId: number | null; account: string; counted: boolean } | null;
}

export interface Merchant {
  id: number;
  key: string;
  name: string;
  isPerson: boolean;
  categoryId: number | null;
  ruleCategoryId: number;
  excluded: boolean;
  /** One of the user's own accounts: money moved there is not spending. */
  ownAccount: boolean;
  totalMinor: number;
  count: number;
  transactions: number;
  share: number;
  lastDate: string | null;
}

export interface Group {
  id: number;
  source: 'auto' | 'manual';
  status: 'active' | 'dismissed';
  outMinor: number;
  inMinor: number;
  netMinor: number;
  date: string;
  members: { id: number; date: string; description: string; merchant: string; amountMinor: number; currency: string; baseAmountMinor: number | null; sharePercent: number | null }[];
}

export interface Reconciliation {
  ok: boolean;
  badRows: number;
  totals: { outMinor: number; inMinor: number } | null;
  messages: string[];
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
  alreadyImported: boolean;
}

export interface FxResult {
  converted: number;
  missing: number;
  error: string | null;
}

export interface ImportReport {
  filename: string;
  error: string | null;
  statements: StatementReport[];
  roundTripsFound: number;
  /** Moves between the user's own imported accounts found; both sides are ignored. */
  ownTransfersFound: number;
  fx: FxResult | null;
}

export interface ImportRow {
  id: number;
  filename: string;
  bank: string;
  currency: string;
  periodFrom: string | null;
  periodTo: string | null;
  reconciled: boolean;
  importedAt: string;
  outTotalMinor: number | null;
  inTotalMinor: number | null;
  transactions: number;
  report: StatementReport;
}

export interface Rule {
  id: number;
  pattern: string;
  categoryId: number;
  source: 'builtin' | 'user';
}
