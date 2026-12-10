import { describe, expect, it } from 'vitest';
import { analytics, loadState, merchantsList } from '../src/analytics/queries';
import { importParsed } from '../src/import/importer';
import { parsePersonal } from '../src/personal';
import { Session } from '../src/session';

// A made-up personal.json.
const PERSONAL = JSON.stringify({
  categories: { restaurants: ['Corner Bistro Nine'], 'Bills & utilities': ['Building Association'] },
  incomeSources: ['acme'],
  ownAccounts: ['my savings bank'],
  exclude: ['broker one'],
  netPersonTransfers: true,
});

const noNetwork = (() => {
  throw new Error('no network in tests');
}) as unknown as typeof fetch;

describe('personal.json', () => {
  it('says what is wrong with a broken file', () => {
    expect(() => parsePersonal('{')).toThrow(/not valid JSON/);
    expect(() => parsePersonal('{"incomeSource": []}')).toThrow(/incomeSource/);
    expect(parsePersonal('﻿{}')).toMatchObject({ categories: {}, exclude: [] });
  });

  it('applies the user’s rules to the session, and new destinations start with them', async () => {
    const session = new Session(noNetwork);
    session.setPersonal('personal.json', PERSONAL);
    expect(session.personalSummary()).toMatchObject({ found: true, error: null, categoryWords: 2, incomeSources: ['acme'] });
    session.restart(); // the rules carry over to the next import
    const db = session.db;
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
    session.end();
  });
});
