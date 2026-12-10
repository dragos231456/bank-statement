import type { Db } from '../db';
import { getSetting, transaction } from '../db';
import { detectRoundTrips, type DetectTx } from './detect';

export const DEFAULT_WINDOW_DAYS = 3;

export function windowDays(db: Db): number {
  const raw = getSetting(db, 'round_trip_window_days');
  const v = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_WINDOW_DAYS;
}

/** Finds new round trips among all transactions and stores them as active 'auto' groups. Returns how many. */
export function runDetection(db: Db): number {
  const txs = db
    .prepare("SELECT id, date, kind, amount_minor AS amountMinor, currency, merchant_id AS merchantId FROM transactions WHERE kind IN ('transfer_out', 'transfer_in') AND own_pair_id IS NULL")
    .all() as unknown as DetectTx[];
  const inGroup = new Set((db.prepare('SELECT transaction_id AS id FROM offset_members').all() as { id: number }[]).map((r) => r.id));
  const pairs = detectRoundTrips(txs, inGroup, windowDays(db));
  transaction(db, () => {
    for (const ids of pairs) insertGroup(db, ids, 'auto');
  });
  return pairs.length;
}

function insertGroup(db: Db, ids: number[], source: 'auto' | 'manual'): number {
  const groupId = Number(db.prepare("INSERT INTO offset_groups(source, status, created_at) VALUES (?, 'active', ?)").run(source, new Date().toISOString()).lastInsertRowid);
  const add = db.prepare('INSERT INTO offset_members(group_id, transaction_id) VALUES (?, ?)');
  for (const id of ids) add.run(groupId, id);
  return groupId;
}

export class GroupError extends Error {}

/**
 * A group made by hand from selected transactions (at least one outflow). Transactions in a dismissed
 * group are taken out of it; transactions in an active group can't be grouped again.
 */
export function createManualGroup(db: Db, ids: number[]): number {
  const unique = [...new Set(ids)];
  if (unique.length < 2) throw new GroupError('Select at least two transactions.');
  return transaction(db, () => {
    const marks = unique.map(() => '?').join(',');
    const rows = db.prepare(`SELECT id, amount_minor AS amount FROM transactions WHERE id IN (${marks})`).all(...unique) as { id: number; amount: number }[];
    if (rows.length !== unique.length) throw new GroupError('Some transactions no longer exist.');
    if (!rows.some((r) => r.amount < 0)) throw new GroupError('Select at least one payment (money out).');
    const active = db
      .prepare(`SELECT m.transaction_id AS id FROM offset_members m JOIN offset_groups g ON g.id = m.group_id WHERE g.status = 'active' AND m.transaction_id IN (${marks})`)
      .all(...unique) as { id: number }[];
    if (active.length) throw new GroupError('Some of these transactions are already simplified. Undo that first.');
    db.prepare(`DELETE FROM offset_groups WHERE id IN (SELECT group_id FROM offset_members WHERE transaction_id IN (${marks}))`).run(...unique);
    return insertGroup(db, unique, 'manual');
  });
}

/** Undo (dismissed) or restore (active). A dismissed group stays stored so its pair isn't detected again. */
export function setGroupStatus(db: Db, id: number, status: 'active' | 'dismissed'): boolean {
  return db.prepare('UPDATE offset_groups SET status = ? WHERE id = ?').run(status, id).changes > 0;
}
