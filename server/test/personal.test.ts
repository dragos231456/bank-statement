import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

// A made-up personal.json; the user's own file is never read by tests.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-personal-'));
const file = path.join(dir, 'personal.json');
fs.writeFileSync(
  file,
  JSON.stringify({
    categories: { restaurants: ['Corner Bistro Nine'], 'Bills & utilities': ['Building Association'] },
    incomeSources: ['acme'],
    ownAccounts: ['my savings bank'],
    exclude: ['broker one'],
    netPersonTransfers: true,
  }),
);
process.env.SPEND_PERSONAL_FILE = file;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const noNetwork = (() => {
  throw new Error('no network in tests');
}) as unknown as typeof fetch;

describe('personal.json', () => {
  it('applies the user’s rules to a new session, and new destinations start with them', async () => {
    const { session, endSession } = await import('../src/session');
    const { importParsed } = await import('../src/import/importer');
    const { analytics, loadState, merchantsList } = await import('../src/analytics/queries');
    const { personalSummary } = await import('../src/personal');
    expect(personalSummary()).toMatchObject({ found: true, error: null, categoryWords: 2, incomeSources: ['acme'] });

    const id = crypto.randomUUID();
    const db = session(id).db;
    const t = (description: string, kind: string, amountMinor: number, details = {}) => ({ date: '2026-03-02', description, kind, amountMinor, feeMinor: 0, balanceAfterMinor: null, externalId: description, details, flag: null }) as never;
    await importParsed(db, 'x.pdf', 'sha', [
      {
        bank: 'Alpha',
        currency: 'RON',
        owner: null,
        periodFrom: null,
        periodTo: null,
        summary: null,
        skipped: [],
        reconciliation: { ok: true, badRows: 0, totals: null, messages: [] },
        transactions: [
          t('Corner Bistro Nine', 'card_payment', -5000),
          t('Transfer to Building Association', 'transfer_out', -30000, { to: 'Building Association' }),
          t('Transfer to My Savings Bank', 'transfer_out', -100000, { to: 'My Savings Bank' }),
          t('Transfer to Broker One', 'transfer_out', -200000, { to: 'Broker One' }),
          t('Transfer from ACME SRL', 'transfer_in', 900000, { from: 'ACME SRL', reference: 'bonus' }),
        ],
      },
    ], noNetwork);

    const st = loadState(db);
    const cat = (name: string) => st.categories.find((c) => c.id === merchantsList(st).find((m) => m.name === name)?.ruleCategoryId)?.slug;
    expect(cat('Corner Bistro Nine')).toBe('restaurants');
    expect(cat('Building Association')).toBe('bills'); // a personal rule also applies to a transfer
    const a = analytics(st);
    expect(a.netPersonTransfers).toBe(true);
    expect(a.totalMinor).toBe(35000); // the own account doesn't count, the broker is excluded
    expect(a.income).toMatchObject({ totalMinor: 900000, count: 1 }); // all money from the income source, not only "salary"
    endSession(id);
  });
});
