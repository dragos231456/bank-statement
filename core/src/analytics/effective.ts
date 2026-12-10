import type { TxKind } from '../import/types';

export interface EffTx {
  id: number;
  date: string;
  kind: TxKind;
  /** Signed amount in the base currency; null when no exchange rate is known yet. */
  baseAmountMinor: number | null;
  merchantId: number;
  categoryOverrideId: number | null;
  excludedOverride: 0 | 1 | null;
  /** The user's share of a split payment, 1-100; null means all of it. */
  sharePercent: number | null;
}

/** What the transaction cost the user: the base amount scaled to their share (e.g. half of a shared hotel). */
export function ownAmount(tx: Pick<EffTx, 'baseAmountMinor' | 'sharePercent'>): number | null {
  if (tx.baseAmountMinor === null) return null;
  if (tx.sharePercent === null) return tx.baseAmountMinor;
  // Round the size, not the signed value, so money out and money in round the same way.
  const share = Math.round((Math.abs(tx.baseAmountMinor) * tx.sharePercent) / 100);
  return tx.baseAmountMinor < 0 ? -share : share;
}

export interface EffMerchant {
  id: number;
  categoryId: number | null;
  excluded: boolean;
}

export interface EffGroup {
  id: number;
  transactionIds: number[];
}

export interface SpendItem {
  date: string;
  merchantId: number;
  categoryId: number;
  /** Positive is money spent; a refund is negative. */
  amountMinor: number;
  /** The transaction the item represents (for a group: its largest outflow). */
  transactionId: number;
  groupId: number | null;
  excluded: boolean;
  /** Money a person sent back (only with `netPersonTransfers`); its amount is negative. */
  paidBack: boolean;
}

export interface SpendOptions {
  /**
   * Global switch: money received from people counts as paying back things the user paid for, so it is
   * subtracted from spending (on that person, category People unless set otherwise).
   */
  netPersonTransfers?: boolean;
  /** Transactions that are income (salary); never spending, never "paid back". */
  incomeTxIds?: Set<number>;
}

export interface SpendResult {
  items: SpendItem[];
  /** Spending rows left out because their exchange rate is missing. */
  missingRate: number;
}

/** Money out of these kinds is spending. Top-ups, exchanges and moves between own accounts never are. */
const SPEND_KINDS = new Set<TxKind>(['card_payment', 'transfer_out', 'atm', 'fee', 'other']);

/**
 * The one definition of "spend". Every chart and total aggregates the items this returns.
 * A split transaction counts only the user's share, also inside a round-trip group.
 * `categoryOf` gives the category from rules when neither the transaction nor its destination has one set by hand.
 * With `netPersonTransfers`, transfers in from people are negative spending (they paid their part back).
 */
export function computeSpend(
  txs: EffTx[],
  merchants: Map<number, EffMerchant>,
  groups: EffGroup[],
  categoryOf: (tx: EffTx) => number,
  options: SpendOptions = {},
): SpendResult {
  const items: SpendItem[] = [];
  let missingRate = 0;
  const byId = new Map(txs.map((t) => [t.id, t]));
  const grouped = new Set<number>();

  const category = (tx: EffTx) => tx.categoryOverrideId ?? merchants.get(tx.merchantId)?.categoryId ?? categoryOf(tx);
  const excluded = (tx: EffTx) => (tx.excludedOverride !== null ? tx.excludedOverride === 1 : (merchants.get(tx.merchantId)?.excluded ?? false));
  const item = (tx: EffTx, amountMinor: number, groupId: number | null, paidBack = false): SpendItem => ({
    date: tx.date,
    merchantId: tx.merchantId,
    categoryId: category(tx),
    amountMinor,
    transactionId: tx.id,
    groupId,
    excluded: excluded(tx),
    paidBack,
  });

  for (const g of groups) {
    const members = g.transactionIds.map((id) => byId.get(id)).filter((t) => t !== undefined);
    members.forEach((m) => grouped.add(m.id));
    if (members.some((m) => m.baseAmountMinor === null)) {
      missingRate++;
      continue;
    }
    const outflows = members.filter((m) => ownAmount(m)! < 0);
    if (!outflows.length) continue;
    const net = -members.reduce((s, m) => s + ownAmount(m)!, 0);
    const largest = outflows.reduce((a, b) => (ownAmount(b)! < ownAmount(a)! ? b : a));
    items.push(item(largest, Math.max(0, net), g.id));
  }

  for (const tx of txs) {
    if (grouped.has(tx.id)) continue;
    const isSpend = SPEND_KINDS.has(tx.kind) && (tx.baseAmountMinor === null || tx.baseAmountMinor < 0);
    const isRefund = tx.kind === 'refund';
    const isPaidBack =
      options.netPersonTransfers === true && tx.kind === 'transfer_in' && !options.incomeTxIds?.has(tx.id) && (tx.baseAmountMinor === null || tx.baseAmountMinor > 0);
    if (!isSpend && !isRefund && !isPaidBack) continue;
    if (tx.baseAmountMinor === null) {
      missingRate++;
      continue;
    }
    items.push(item(tx, -ownAmount(tx)!, null, isPaidBack));
  }

  items.sort((a, b) => a.date.localeCompare(b.date) || a.transactionId - b.transactionId);
  return { items, missingRate };
}
