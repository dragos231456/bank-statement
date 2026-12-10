import { buildCategoryContext, type CategoryContext, ruleCategory, type Rule } from '../categorize/categorize';
import type { Db } from '../db';
import { getSetting } from '../db';
import { shiftDate } from '../fx/rates';
import type { TxDetails, TxKind } from '../import/types';
import { canBeIncome, findIncome, incomeKeywords } from './income';
import { ownTransfersCounted } from '../transfers/ownTransfers';
import { computeSpend, type EffGroup, type EffMerchant, type EffTx, ownAmount, type SpendItem } from './effective';

export interface Category {
  id: number;
  slug: string | null;
  name: string;
  color: string;
  sort: number;
}

interface TxRow extends EffTx {
  description: string;
  amountMinor: number;
  currency: string;
  feeMinor: number;
  details: string;
  flag: string | null;
  importId: number;
  /** The kind the bank gave; `kind` is `internal` when the row is a move between the user's own accounts. */
  rawKind: TxKind;
  ownPairId: number | null;
  incomeOverride: 0 | 1 | null;
}

interface MerchantRow {
  id: number;
  key: string;
  displayName: string;
  categoryId: number | null;
  excluded: number;
  ownAccount: number;
  income: number | null;
}

/** Everything the analytics need, loaded once per request. A personal statement history is a few thousand rows. */
export function loadState(db: Db) {
  const txs = db
    .prepare(
      `SELECT id, import_id AS importId, date, description, kind, amount_minor AS amountMinor, currency, fee_minor AS feeMinor, details, flag,
              base_amount_minor AS baseAmountMinor, merchant_id AS merchantId, category_override_id AS categoryOverrideId, excluded_override AS excludedOverride,
              share_percent AS sharePercent, own_pair_id AS ownPairId, income_override AS incomeOverride
       FROM transactions ORDER BY date, id`,
    )
    .all() as unknown as TxRow[];
  const merchantRows = db
    .prepare('SELECT id, key, display_name AS displayName, category_id AS categoryId, excluded, own_account AS ownAccount, income FROM merchants')
    .all() as unknown as MerchantRow[];
  const categories = db.prepare('SELECT id, slug, name, color, sort FROM categories ORDER BY sort, name').all() as unknown as Category[];
  const rules = db.prepare('SELECT pattern, category_id AS categoryId, source FROM category_rules').all() as unknown as Rule[];
  const groupRows = db
    .prepare('SELECT g.id, g.source, g.status, m.transaction_id AS txId FROM offset_groups g JOIN offset_members m ON m.group_id = g.id ORDER BY g.id')
    .all() as { id: number; source: string; status: string; txId: number }[];

  const ctx = buildCategoryContext(categories, rules);
  const merchants = new Map(merchantRows.map((m) => [m.id, m]));
  // A move between the user's own accounts counts like any other row unless the user turned that off; a destination
  // marked as their own account never counts. Left out, such a row is `internal`: never spending or income.
  const countOwnTransfers = ownTransfersCounted(db);
  for (const t of txs) {
    t.rawKind = t.kind;
    if ((t.ownPairId !== null && !countOwnTransfers) || merchants.get(t.merchantId)?.ownAccount === 1) t.kind = 'internal';
  }
  const effMerchants = new Map<number, EffMerchant>(merchantRows.map((m) => [m.id, { id: m.id, categoryId: m.categoryId, excluded: m.excluded === 1 }]));

  const groups = new Map<number, { id: number; source: string; status: string; transactionIds: number[] }>();
  const groupOfTx = new Map<number, number>();
  for (const r of groupRows) {
    let g = groups.get(r.id);
    if (!g) groups.set(r.id, (g = { id: r.id, source: r.source, status: r.status, transactionIds: [] }));
    g.transactionIds.push(r.txId);
    groupOfTx.set(r.txId, r.id);
  }
  const activeGroups: EffGroup[] = [...groups.values()].filter((g) => g.status === 'active');

  const ruleCat = (merchantId: number, kind: TxKind) => ruleCategory(ctx, merchants.get(merchantId)?.key ?? '', kind);
  // A counted move between own accounts goes to its own category, not to the destination's rules.
  const ownAccountsId = ctx.slugToId.get('own-accounts') ?? ctx.uncategorizedId;
  const autoCat = (t: { merchantId: number; kind: TxKind; ownPairId: number | null }) => (t.ownPairId !== null ? ownAccountsId : ruleCat(t.merchantId, t.kind));
  const netPersonTransfers = getSetting(db, 'net_person_transfers') === '1';
  const payerIncome = new Map(merchantRows.filter((m) => m.income !== null).map((m) => [m.id, m.income === 1]));
  const incomeTxIds = findIncome(
    txs.map((t) => ({ ...t, merchantKey: merchants.get(t.merchantId)?.key ?? '' })),
    incomeKeywords(db),
    payerIncome,
  );
  const spend = computeSpend(txs, effMerchants, activeGroups, (tx) => autoCat(tx as TxRow), { netPersonTransfers, incomeTxIds });
  const baseCurrency = getSetting(db, 'base_currency');

  const importAccount = new Map(
    (db.prepare('SELECT id, bank, currency FROM imports').all() as { id: number; bank: string; currency: string }[]).map((i) => [i.id, `${i.bank} ${i.currency}`]),
  );
  return { txs, merchants, categories, ctx, groups, groupOfTx, spend, baseCurrency, ruleCat, autoCat, netPersonTransfers, countOwnTransfers, incomeTxIds, importAccount };
}

export type State = ReturnType<typeof loadState>;

/**
 * The period just before [from, to] with the same length. A range of whole calendar months maps to
 * the same number of whole months before it (November -> October, not Oct 2-31).
 */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const pTo = shiftDate(from, -1);
  const wholeMonths = from.endsWith('-01') && shiftDate(to, 1).endsWith('-01');
  if (wholeMonths) {
    const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
    const d = new Date(`${from}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - months);
    return { from: d.toISOString().slice(0, 10), to: pTo };
  }
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
  return { from: shiftDate(pTo, -days), to: pTo };
}

const inRange = (date: string, from?: string, to?: string) => (!from || date >= from) && (!to || date <= to);
const sum = (items: SpendItem[]) => items.reduce((s, i) => s + i.amountMinor, 0);

export function analytics(state: State, from?: string, to?: string) {
  const all = state.spend.items;
  const items = all.filter((i) => !i.excluded && inRange(i.date, from, to));
  const excluded = all.filter((i) => i.excluded && inRange(i.date, from, to));
  const catById = new Map(state.categories.map((c) => [c.id, c]));

  let previous: { from: string; to: string; totalMinor: number } | null = null;
  if (from && to) {
    const { from: pFrom, to: pTo } = previousPeriod(from, to);
    const hasData = state.txs.some((t) => t.date <= pTo);
    if (hasData) previous = { from: pFrom, to: pTo, totalMinor: sum(all.filter((i) => !i.excluded && inRange(i.date, pFrom, pTo))) };
  }

  const byCategory = groupBy(items, (i) => i.categoryId).map(([id, list]) => {
    const c = catById.get(id);
    return { categoryId: id, name: c?.name ?? 'Unknown', color: c?.color ?? '#adb5bd', totalMinor: sum(list), count: list.length };
  });
  byCategory.sort((a, b) => b.totalMinor - a.totalMinor);

  const byMerchant = groupBy(items, (i) => i.merchantId).map(([id, list]) => ({
    merchantId: id,
    name: state.merchants.get(id)?.displayName ?? 'Unknown',
    categoryId: dominant(list.map((i) => i.categoryId)),
    totalMinor: sum(list),
    count: list.length,
  }));
  byMerchant.sort((a, b) => b.totalMinor - a.totalMinor);

  const byMonth = groupBy(items, (i) => i.date.slice(0, 7))
    .map(([month, list]) => ({
      month,
      totalMinor: sum(list),
      byCategory: Object.fromEntries(groupBy(list, (i) => i.categoryId).map(([id, l]) => [id, sum(l)])),
    }))
    .sort((a, b) => a.month.localeCompare(b.month));

  const txById = new Map(state.txs.map((t) => [t.id, t]));
  const largest = [...items]
    .sort((a, b) => b.amountMinor - a.amountMinor)
    .slice(0, 10)
    .map((i) => ({
      transactionId: i.transactionId,
      date: i.date,
      description: txById.get(i.transactionId)?.description ?? '',
      merchantId: i.merchantId,
      merchant: state.merchants.get(i.merchantId)?.displayName ?? '',
      categoryId: i.categoryId,
      amountMinor: i.amountMinor,
      groupId: i.groupId,
    }));

  // Money moved into other currencies isn't spending here; it's spent from that currency's account,
  // which only counts once that account's statement is imported too.
  const imported = new Set(state.txs.map((t) => t.currency));
  const exchangedTo = new Map<string, number>();
  for (const t of state.txs) {
    if (t.kind !== 'exchange' || t.amountMinor >= 0 || !inRange(t.date, from, to)) continue;
    const cur = (JSON.parse(t.details) as TxDetails).original?.currency ?? '?';
    exchangedTo.set(cur, (exchangedTo.get(cur) ?? 0) - (t.baseAmountMinor ?? 0));
  }
  const exchanges = [...exchangedTo.entries()].map(([currency, outMinor]) => ({ currency, outMinor, statementImported: imported.has(currency) }));

  const dates = state.txs.map((t) => t.date);
  return {
    exchanges,
    baseCurrency: state.baseCurrency,
    from: from ?? null,
    to: to ?? null,
    dataRange: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
    totalMinor: sum(items),
    count: items.filter((i) => !i.paidBack).length,
    excludedTotalMinor: sum(excluded),
    netPersonTransfers: state.netPersonTransfers,
    /** Money people sent back, already subtracted from the total (positive number). */
    paidBackMinor: -sum(items.filter((i) => i.paidBack)),
    previous,
    byCategory,
    byMerchant,
    byMonth,
    largest,
    missingRate: state.spend.missingRate,
    income: incomeSummary(state, from, to),
  };
}

/**
 * Chart color slot per category (1-7), by all-time spending rank, so a category keeps its color whatever
 * period is shown. Uncategorized and the tail get no slot: they're drawn in gray / folded into "Other".
 */
export function chartSlots(state: State): Record<number, number> {
  const uncategorized = state.ctx.uncategorizedId;
  const ranked = analytics(state).byCategory.filter((c) => c.categoryId !== uncategorized && c.totalMinor > 0);
  return Object.fromEntries(ranked.slice(0, 7).map((c, i) => [c.categoryId, i + 1]));
}

/** Money received from income sources (salary), separate from spending. */
export function incomeSummary(state: State, from?: string, to?: string) {
  const rows = state.txs.filter((t) => state.incomeTxIds.has(t.id) && inRange(t.date, from, to));
  const counted = rows.filter((t) => t.baseAmountMinor !== null);
  const total = (list: TxRow[]) => list.reduce((s, t) => s + t.baseAmountMinor!, 0);
  const bySource = groupBy(counted, (t) => t.merchantId)
    .map(([id, list]) => ({ merchantId: id, name: state.merchants.get(id)?.displayName ?? '', totalMinor: total(list), count: list.length }))
    .sort((a, b) => b.totalMinor - a.totalMinor);
  const byMonth = groupBy(counted, (t) => t.date.slice(0, 7))
    .map(([month, list]) => ({ month, totalMinor: total(list) }))
    .sort((a, b) => a.month.localeCompare(b.month));
  // Everyone who sent money in the period, so the user can pick what is income.
  const received = state.txs.filter((t) => canBeIncome(t.kind, t.amountMinor) && inRange(t.date, from, to) && t.baseAmountMinor !== null);
  const payers = groupBy(received, (t) => t.merchantId)
    .map(([id, list]) => {
      const m = state.merchants.get(id);
      const incomeCount = list.filter((t) => state.incomeTxIds.has(t.id)).length;
      return {
        merchantId: id,
        name: m?.displayName ?? '',
        totalMinor: total(list),
        count: list.length,
        months: new Set(list.map((t) => t.date.slice(0, 7))).size,
        incomeCount,
        /** The user's choice for this payer: true, false, or null (by keywords). */
        choice: m?.income === null || m?.income === undefined ? null : m.income === 1,
      };
    })
    .sort((a, b) => b.totalMinor - a.totalMinor);
  return { totalMinor: total(counted), count: counted.length, missingRate: rows.length - counted.length, bySource, byMonth, payers };
}

export function merchantsList(state: State, from?: string, to?: string) {
  const items = state.spend.items.filter((i) => inRange(i.date, from, to));
  const byMerchant = new Map(groupBy(items, (i) => i.merchantId));
  const txCount = new Map<number, number>();
  const kinds = new Map<number, TxKind[]>();
  for (const t of state.txs) {
    if (!inRange(t.date, from, to)) continue;
    txCount.set(t.merchantId, (txCount.get(t.merchantId) ?? 0) + 1);
    const list = kinds.get(t.merchantId);
    if (list) list.push(t.kind);
    else kinds.set(t.merchantId, [t.kind]);
  }
  const counted = items.filter((i) => !i.excluded);
  const totalCounted = sum(counted);
  return [...state.merchants.values()]
    // Destinations marked as an own account count nothing, but stay listed so the mark can be undone.
    .filter((m) => byMerchant.has(m.id) || (m.ownAccount === 1 && txCount.has(m.id)))
    .map((m) => {
      const list = byMerchant.get(m.id) ?? [];
      const kind = dominant<TxKind>(kinds.get(m.id) ?? ['other']);
      const totalMinor = sum(list);
      return {
        id: m.id,
        key: m.key,
        name: m.displayName,
        isPerson: m.key.startsWith('person:'),
        categoryId: m.categoryId,
        ruleCategoryId: state.ruleCat(m.id, kind),
        excluded: m.excluded === 1,
        ownAccount: m.ownAccount === 1,
        totalMinor,
        count: list.length,
        transactions: txCount.get(m.id) ?? 0,
        share: m.excluded || !totalCounted ? 0 : totalMinor / totalCounted,
        lastDate: list[list.length - 1]?.date ?? null,
      };
    })
    .sort((a, b) => b.totalMinor - a.totalMinor);
}

export interface TxFilter {
  from?: string;
  to?: string;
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

export function transactionsList(state: State, f: TxFilter) {
  const countedBy = new Map<number, SpendItem>();
  for (const i of state.spend.items) countedBy.set(i.transactionId, i);
  const q = f.q?.toLowerCase().trim();
  const rows = state.txs
    .map((t) => {
      const m = state.merchants.get(t.merchantId);
      const autoCategoryId = m?.categoryId ?? state.autoCat(t);
      const categoryId = t.categoryOverrideId ?? autoCategoryId;
      const excluded = t.excludedOverride !== null ? t.excludedOverride === 1 : m?.excluded === 1;
      const groupId = state.groupOfTx.get(t.id) ?? null;
      const group = groupId ? state.groups.get(groupId)! : null;
      const item = countedBy.get(t.id);
      return {
        id: t.id,
        importId: t.importId,
        date: t.date,
        description: t.description,
        kind: t.rawKind,
        amountMinor: t.amountMinor,
        currency: t.currency,
        baseAmountMinor: t.baseAmountMinor,
        feeMinor: t.feeMinor,
        details: JSON.parse(t.details) as TxDetails,
        flag: t.flag,
        merchantId: t.merchantId,
        merchant: m?.displayName ?? '',
        categoryId,
        /** The category without the transaction's own override (destination's, else rules). */
        autoCategoryId,
        categoryOverrideId: t.categoryOverrideId,
        excluded,
        excludedOverride: t.excludedOverride,
        sharePercent: t.sharePercent,
        group: group ? { id: group.id, status: group.status, source: group.source } : null,
        /** What this row adds to the spending total (for a group: the net, on its largest outflow). */
        countedMinor: item && !item.excluded ? item.amountMinor : null,
        /** Money received from an income source (salary). */
        income: state.incomeTxIds.has(t.id),
        incomeOverride: t.incomeOverride,
        /** Could be income: money received, not a move between own accounts. */
        canBeIncome: canBeIncome(t.kind, t.amountMinor),
        /** A move between the user's own accounts: the other side, or the destination marked as an own account. */
        ownTransfer:
          m?.ownAccount === 1
            ? { pairId: t.ownPairId, account: m.displayName, counted: false }
            : t.ownPairId !== null
              ? { ...ownSide(state, t.ownPairId), counted: state.countOwnTransfers }
              : null,
      };
    })
    .filter(
      (r) =>
        inRange(r.date, f.from, f.to) &&
        (f.categoryId === undefined || r.categoryId === f.categoryId) &&
        (f.merchantId === undefined || r.merchantId === f.merchantId) &&
        (!f.kind || r.kind === f.kind) &&
        (f.excluded !== 'only' || r.excluded) &&
        (f.excluded !== 'hide' || !r.excluded) &&
        (f.counted !== 'only' || r.countedMinor !== null) &&
        (f.income !== 'only' || r.income) &&
        (!q || r.description.toLowerCase().includes(q) || r.merchant.toLowerCase().includes(q) || JSON.stringify(r.details).toLowerCase().includes(q)),
    )
    .reverse();
  const offset = f.offset ?? 0;
  const limit = f.limit ?? 200;
  return { total: rows.length, rows: rows.slice(offset, offset + limit) };
}

function ownSide(state: State, pairId: number) {
  const other = state.txs.find((t) => t.id === pairId);
  return { pairId, account: other ? `${state.importAccount.get(other.importId) ?? other.currency}` : '' };
}

export function groupsList(state: State) {
  const txById = new Map(state.txs.map((t) => [t.id, t]));
  return [...state.groups.values()]
    .map((g) => {
      const members = g.transactionIds.map((id) => txById.get(id)).filter((t) => t !== undefined);
      const own = (m: TxRow) => ownAmount(m) ?? m.amountMinor;
      const outMinor = -members.filter((m) => own(m) < 0).reduce((s, m) => s + own(m), 0);
      const inMinor = members.filter((m) => own(m) > 0).reduce((s, m) => s + own(m), 0);
      return {
        id: g.id,
        source: g.source,
        status: g.status,
        outMinor,
        inMinor,
        netMinor: Math.max(0, outMinor - inMinor),
        members: members.map((m) => ({
          id: m.id,
          date: m.date,
          description: m.description,
          merchant: state.merchants.get(m.merchantId)?.displayName ?? '',
          amountMinor: m.amountMinor,
          currency: m.currency,
          baseAmountMinor: m.baseAmountMinor,
          sharePercent: m.sharePercent,
        })),
        date: members.reduce((d, m) => (m.date > d ? m.date : d), ''),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

function groupBy<T, K>(list: T[], key: (t: T) => K): [K, T[]][] {
  const map = new Map<K, T[]>();
  for (const it of list) {
    const k = key(it);
    const arr = map.get(k);
    if (arr) arr.push(it);
    else map.set(k, [it]);
  }
  return [...map.entries()];
}

function dominant<T>(list: T[]): T {
  const counts = new Map<T, number>();
  let best = list[0];
  for (const v of list) {
    const n = (counts.get(v) ?? 0) + 1;
    counts.set(v, n);
    if (n > (counts.get(best) ?? 0)) best = v;
  }
  return best;
}

export type { CategoryContext };
