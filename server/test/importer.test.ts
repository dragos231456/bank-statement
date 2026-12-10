import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analytics, loadState } from '../src/analytics/queries';
import { seedCategories } from '../src/categorize/categorize';
import { type Db, openDb } from '../src/db';
import { deleteImport, importParsed } from '../src/import/importer';
import type { TextLine } from '../src/import/pdfText';
import { revolutPdf } from '../src/import/revolutPdf';
import { setGroupStatus } from '../src/simplify/groups';

// Made from a real statement (scrub-fixture): it holds real amounts and merchants, so it lives in the
// gitignored test/private/ folder and these tests run only where it exists.
const FIXTURE = path.join(import.meta.dirname, 'private/revolut-ron-2026.json');
const hasFixture = fs.existsSync(FIXTURE);
const lines: TextLine[] = hasFixture ? JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) : [];
const noNetwork = (() => {
  throw new Error('no network in tests');
}) as unknown as typeof fetch;

let dir: string;
let db: Db;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-test-'));
  db = openDb(':memory:');
  seedCategories(db);
});
afterAll(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const parse = () => revolutPdf.parse(lines);
const rowCount = hasFixture ? parse()[0].transactions.length : 0;

describe.skipIf(!hasFixture)('importer on the scrubbed statement', () => {
  let roundTrips = 0;

  it('imports every row and sets the base currency', async () => {
    const r = await importParsed(db, 'a.pdf', 'sha-a', parse(), noNetwork);
    expect(r.statements[0]).toMatchObject({ added: rowCount, duplicates: 0, alreadyImported: false, reconciliation: { ok: true } });
    expect(r.fx).toMatchObject({ missing: 0, error: null });
    roundTrips = r.roundTripsFound;
  });

  it('refuses the same file twice', async () => {
    const r = await importParsed(db, 'a.pdf', 'sha-a', parse(), noNetwork);
    expect(r.statements[0]).toMatchObject({ alreadyImported: true, added: 0 });
  });

  it('skips rows already imported from an overlapping statement', async () => {
    const r = await importParsed(db, 'b.pdf', 'sha-b', parse(), noNetwork);
    expect(r.statements[0]).toMatchObject({ added: 0, duplicates: rowCount });
    expect(r.roundTripsFound).toBe(0);
  });

  it('counts spending as money out minus top-ups, exchanges, money in and netted round trips', () => {
    const state = loadState(db);
    const a = analytics(state);
    const spendOut = state.txs.filter((t) => ['card_payment', 'transfer_out', 'atm', 'fee', 'other'].includes(t.kind)).reduce((s, t) => s - t.amountMinor, 0);
    const refunds = state.txs.filter((t) => t.kind === 'refund').reduce((s, t) => s + t.amountMinor, 0);
    const netted = [...state.groups.values()].filter((g) => g.status === 'active').length;
    expect(roundTrips).toBe(netted);
    const groupedOut = [...state.groups.values()]
      .flatMap((g) => g.transactionIds)
      .map((id) => state.txs.find((t) => t.id === id)!)
      .filter((t) => t.amountMinor < 0)
      .reduce((s, t) => s - t.amountMinor, 0);
    // Auto groups are exact round trips, so each nets to zero.
    expect(a.totalMinor).toBe(spendOut - refunds - groupedOut);
    expect(a.byCategory.reduce((s, c) => s + c.totalMinor, 0)).toBe(a.totalMinor);
  });

  it('excluding a destination removes it from the total; undoing a round trip puts it back', () => {
    const before = analytics(loadState(db)).totalMinor;
    const lidl = db.prepare("SELECT id FROM merchants WHERE key = 'lidl'").get() as { id: number };
    const lidlTotal = analytics(loadState(db)).byMerchant.find((m) => m.merchantId === lidl.id)!.totalMinor;
    db.prepare('UPDATE merchants SET excluded = 1 WHERE id = ?').run(lidl.id);
    expect(analytics(loadState(db)).totalMinor).toBe(before - lidlTotal);
    db.prepare('UPDATE merchants SET excluded = 0 WHERE id = ?').run(lidl.id);

    const group = [...loadState(db).groups.values()][0];
    if (group) {
      const state = loadState(db);
      const out = group.transactionIds.map((id) => state.txs.find((t) => t.id === id)!).find((t) => t.amountMinor < 0)!;
      setGroupStatus(db, group.id, 'dismissed');
      expect(analytics(loadState(db)).totalMinor).toBe(before - out.amountMinor);
      setGroupStatus(db, group.id, 'active');
    }
  });

  it('remembers a destination’s category across imports and deletes cleanly', async () => {
    const shop = db.prepare("SELECT m.id FROM merchants m JOIN transactions t ON t.merchant_id = m.id WHERE t.kind = 'card_payment' LIMIT 1").get() as { id: number };
    db.prepare('UPDATE merchants SET category_id = (SELECT id FROM categories WHERE slug = ?) WHERE id = ?').run('shopping', shop.id);
    const imports = db.prepare('SELECT id FROM imports').all() as { id: number }[];
    for (const i of imports) deleteImport(db, i.id);
    expect((db.prepare('SELECT COUNT(*) AS n FROM transactions').get() as { n: number }).n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM offset_groups').get() as { n: number }).n).toBe(0);
    await importParsed(db, 'a.pdf', 'sha-a2', parse(), noNetwork);
    const shopping = (db.prepare("SELECT id FROM categories WHERE slug = 'shopping'").get() as { id: number }).id;
    expect(analytics(loadState(db)).byMerchant.find((m) => m.merchantId === shop.id)!.categoryId).toBe(shopping);
  });
});
