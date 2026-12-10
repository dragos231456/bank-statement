import type { Db } from '../db';
import { getSetting, transaction } from '../db';
import type { TxDetails, TxKind } from '../import/types';
import { normalizeText, sameName } from '../merchants/normalize';

/**
 * Moves between the user's own accounts ("top up Revolut from the BCR card", "transfer to my savings
 * at another bank") show up twice: money out of one imported account, money in to another. Both
 * sides are paired and ignored, whatever the banks. Nothing here knows a bank by name.
 */
export interface OwnTx {
  id: number;
  date: string;
  kind: TxKind;
  amountMinor: number;
  currency: string;
  description: string;
  details: TxDetails;
  /** The imported account it belongs to. */
  account: { bank: string; currency: string; owner: string | null };
}

const OUT_KINDS = new Set<TxKind>(['card_payment', 'transfer_out', 'other', 'internal']);
const IN_KINDS = new Set<TxKind>(['topup', 'transfer_in', 'other', 'internal']);
/** Banks post the two sides on different days (card payments settle later). */
export const OWN_WINDOW_DAYS = 3;
/** A card top-up can be converted on the way: the sides may differ by a little. */
const TOLERANCE = 0.02;

const accountKey = (a: OwnTx['account']) => `${normalizeText(a.bank)}|${a.currency}|${normalizeText(a.owner ?? '')}`;
const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
const words = (s: string) => ` ${normalizeText(s).replace(/[^a-z0-9]+/g, ' ')} `;
const mentions = (text: string, name: string) => name.trim() !== '' && words(text).includes(words(name));

/**
 * Something on either side says the money stays with the user: a top-up (always the user's own money),
 * a side already known to be a move between own accounts, the other account's bank named as the payee or
 * payer ("Revolut" on the BCR card), or the account holder's own name as the counterparty.
 */
function looksOwn(out: OwnTx, inn: OwnTx): boolean {
  const owners = [out.account.owner, inn.account.owner].filter((o): o is string => !!o);
  const to = out.details.to?.split(',')[0];
  const from = inn.details.from?.split(',')[0];
  const isOwner = (name: string) => owners.some((o) => sameName(name, o));
  // Someone else named on a side (a friend sending back the same amount) is never a move between own accounts.
  const stranger = (name: string | undefined, otherBank: string) => !!name && owners.length > 0 && !isOwner(name) && !mentions(name, otherBank);
  if ((out.kind === 'transfer_out' && stranger(to, inn.account.bank)) || (inn.kind === 'transfer_in' && stranger(from, out.account.bank))) return false;

  const outText = `${out.description} ${out.details.to ?? ''}`;
  const inText = `${inn.description} ${inn.details.from ?? ''}`;
  const namesBank = mentions(outText, inn.account.bank) || mentions(inText, out.account.bank);
  // A card payment is a purchase unless it tops up the other account ("Revolut" charged on the BCR card).
  if (out.kind === 'card_payment') return inn.kind === 'topup' || namesBank;
  if (inn.kind === 'topup' || out.kind === 'internal' || inn.kind === 'internal' || namesBank) return true;
  return (!!to && isOwner(to)) || (!!from && isOwner(from));
}

/** Pairs of [money out, money in] that are one move between two of the user's accounts. Each row is in at most one pair. */
export function pairOwnTransfers(txs: OwnTx[], taken: Set<number> = new Set()): [number, number][] {
  const outs = txs.filter((t) => t.amountMinor < 0 && OUT_KINDS.has(t.kind) && !taken.has(t.id));
  const ins = txs.filter((t) => t.amountMinor > 0 && IN_KINDS.has(t.kind) && !taken.has(t.id));
  const candidates: { out: OwnTx; inn: OwnTx; score: number }[] = [];
  for (const out of outs) {
    const size = -out.amountMinor;
    for (const inn of ins) {
      if (inn.currency !== out.currency || accountKey(inn.account) === accountKey(out.account)) continue;
      const diff = Math.abs(inn.amountMinor - size);
      const gap = days(inn.date, out.date);
      if (gap > OWN_WINDOW_DAYS || diff > Math.max(100, Math.round(size * TOLERANCE))) continue;
      if (!looksOwn(out, inn)) continue;
      // Closest amount first, then closest day.
      candidates.push({ out, inn, score: diff / size + gap / 1000 });
    }
  }
  candidates.sort((a, b) => a.score - b.score || a.out.id - b.out.id);
  const used = new Set<number>();
  const pairs: [number, number][] = [];
  for (const c of candidates) {
    if (used.has(c.out.id) || used.has(c.inn.id)) continue;
    used.add(c.out.id);
    used.add(c.inn.id);
    pairs.push([c.out.id, c.inn.id]);
  }
  return pairs;
}

/**
 * Whether moves between the user's own accounts count like any other row (the default: everything in the
 * statements is there, and the user excludes what they want) or are left out on both ends.
 */
export function ownTransfersCounted(db: Db): boolean {
  return getSetting(db, 'count_own_transfers') !== '0';
}

/** Finds new pairs among everything imported and stores them on both rows. Returns how many. */
export function runOwnTransferDetection(db: Db): number {
  const rows = db
    .prepare(
      `SELECT t.id, t.date, t.kind, t.amount_minor AS amountMinor, t.currency, t.description, t.details, t.own_pair_id AS pairId, t.own_pair_dismissed AS dismissed,
              i.bank, i.currency AS accountCurrency, i.owner
       FROM transactions t JOIN imports i ON i.id = t.import_id`,
    )
    .all() as { id: number; date: string; kind: TxKind; amountMinor: number; currency: string; description: string; details: string; pairId: number | null; dismissed: number; bank: string; accountCurrency: string; owner: string | null }[];
  const taken = new Set(rows.filter((r) => r.pairId !== null || r.dismissed === 1).map((r) => r.id));
  // Rows in a round trip stay there.
  for (const r of db.prepare('SELECT transaction_id AS id FROM offset_members').all() as { id: number }[]) taken.add(r.id);
  const pairs = pairOwnTransfers(
    rows.map((r) => ({ ...r, details: JSON.parse(r.details) as TxDetails, account: { bank: r.bank, currency: r.accountCurrency, owner: r.owner } })),
    taken,
  );
  const set = db.prepare('UPDATE transactions SET own_pair_id = ? WHERE id = ?');
  transaction(db, () => {
    for (const [a, b] of pairs) {
      set.run(b, a);
      set.run(a, b);
    }
  });
  return pairs.length;
}

/** The user says a pair is not a move between their accounts: both rows count again, and won't be paired again. */
export function dismissOwnPair(db: Db, txId: number): boolean {
  const row = db.prepare('SELECT own_pair_id AS pairId FROM transactions WHERE id = ?').get(txId) as { pairId: number | null } | undefined;
  if (!row || row.pairId === null) return false;
  db.prepare('UPDATE transactions SET own_pair_id = NULL, own_pair_dismissed = 1 WHERE id IN (?, ?)').run(txId, row.pairId);
  return true;
}
