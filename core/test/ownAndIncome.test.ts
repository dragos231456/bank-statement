import { describe, expect, it } from 'vitest';
import { DEFAULT_INCOME_KEYWORDS, findIncome, type IncomeCandidate } from '../src/analytics/income';
import { analytics, loadState, transactionsList } from '../src/analytics/queries';
import { seedCategories } from '../src/categorize/categorize';
import { openDb, setSetting } from '../src/db';
import { importParsed } from '../src/import/importer';
import { payerOf } from '../src/import/revolutPdf';
import type { ParsedStatement, ParsedTransaction, TxKind } from '../src/import/types';
import { dismissOwnPair, type OwnTx, pairOwnTransfers } from '../src/transfers/ownTransfers';

const noNetwork = (() => {
  throw new Error('no network in tests');
}) as unknown as typeof fetch;

// Two made-up accounts of one person at two banks.
const BANK_A = { bank: 'Alpha Bank', currency: 'RON', owner: 'POP ION' };
const BANK_B = { bank: 'Beta', currency: 'RON', owner: 'Ion Pop' };
let nextId = 1;
const tx = (account: OwnTx['account'], date: string, kind: TxKind, amountMinor: number, description: string, details: OwnTx['details'] = {}): OwnTx => ({
  id: nextId++,
  date,
  kind,
  amountMinor,
  currency: account.currency,
  description,
  details,
  account,
});

describe('moves between own accounts', () => {
  it('pairs a card top-up of the other bank with the top-up it made, even a day apart and converted a little', () => {
    const out = tx(BANK_A, '2026-03-02', 'card_payment', -100006, 'Beta', { to: 'BETA*1234 Dublin, IE' });
    const inn = tx(BANK_B, '2026-03-01', 'topup', 100000, 'Apple Pay top-up by *9999');
    expect(pairOwnTransfers([out, inn])).toEqual([[out.id, inn.id]]);
  });

  it('pairs a transfer to the holder’s own name with the money arriving at the other bank', () => {
    const out = tx(BANK_A, '2026-03-02', 'internal', -50000, 'To own account', { to: 'POP ION' });
    const inn = tx(BANK_B, '2026-03-03', 'transfer_in', 50000, 'Transfer from ION POP', { from: 'ION POP' });
    expect(pairOwnTransfers([out, inn])).toEqual([[out.id, inn.id]]);
  });

  it('never pairs a purchase, a friend, the same account, a big difference or a week apart', () => {
    const shop = tx(BANK_A, '2026-03-02', 'card_payment', -15000, 'Lidl');
    const friendBack = tx(BANK_B, '2026-03-02', 'transfer_in', 15000, 'Transfer from Ana Pavel', { from: 'Ana Pavel' });
    expect(pairOwnTransfers([shop, friendBack])).toEqual([]);

    const toFriend = tx(BANK_A, '2026-03-02', 'transfer_out', -20000, 'Transfer to Ana Pavel', { to: 'Ana Pavel' });
    const topup = tx(BANK_B, '2026-03-02', 'topup', 20000, 'Apple Pay top-up by *1');
    expect(pairOwnTransfers([toFriend, topup])).toEqual([]);

    const sameAccount = tx(BANK_A, '2026-03-02', 'topup', 15000, 'Top-up');
    expect(pairOwnTransfers([tx(BANK_A, '2026-03-02', 'card_payment', -15000, 'Beta'), sameAccount])).toEqual([]);

    expect(pairOwnTransfers([tx(BANK_A, '2026-03-02', 'card_payment', -100000, 'Beta'), tx(BANK_B, '2026-03-02', 'topup', 95000, 'Top-up')])).toEqual([]);
    expect(pairOwnTransfers([tx(BANK_A, '2026-03-02', 'card_payment', -100000, 'Beta'), tx(BANK_B, '2026-03-09', 'topup', 100000, 'Top-up')])).toEqual([]);
  });

  it('matches each side once, the closest amount first', () => {
    const a = tx(BANK_A, '2026-03-02', 'card_payment', -100000, 'Beta');
    const b = tx(BANK_A, '2026-03-02', 'card_payment', -100050, 'Beta');
    const exact = tx(BANK_B, '2026-03-02', 'topup', 100050, 'Top-up');
    const other = tx(BANK_B, '2026-03-02', 'topup', 100000, 'Top-up');
    expect(pairOwnTransfers([a, b, exact, other]).sort()).toEqual([[a.id, other.id], [b.id, exact.id]].sort());
  });
});

describe('Revolut "Payment from"', () => {
  const row = (description: string): ParsedTransaction => ({ date: '2026-01-01', description, kind: 'topup', amountMinor: 1000, feeMinor: 0, balanceAfterMinor: 1000, externalId: null, details: {}, flag: null });
  it('is the holder’s own money when it comes from them, else money received (never "paid back")', () => {
    const own = row('Payment from POP ION');
    payerOf(own, 'Ion Pop');
    expect(own).toMatchObject({ kind: 'topup', details: { from: 'POP ION' } });
    const employer = row('Payment from ACME SRL');
    payerOf(employer, 'Ion Pop');
    expect(employer).toMatchObject({ kind: 'other', details: { from: 'ACME SRL' } });
    const unknownHolder = row('Payment from ACME SRL');
    payerOf(unknownHolder, null);
    expect(unknownHolder.kind).toBe('topup');
  });
});

describe('what counts as income', () => {
  const c = (id: number, amountMinor: number, merchantId: number, reference = '', incomeOverride: 0 | 1 | null = null, kind: TxKind = 'transfer_in'): IncomeCandidate => ({
    id,
    kind,
    amountMinor,
    description: 'Transfer from ACME SRL',
    details: JSON.stringify({ reference }),
    merchantId,
    merchantKey: 'person:acme srl',
    incomeOverride,
  });

  it('finds salary by the default words, with no employer named anywhere', () => {
    expect([...findIncome([c(1, 500000, 7, 'Salariu luna mai'), c(2, 30000, 7, 'Bonus'), c(3, -1000, 7, 'salary')], DEFAULT_INCOME_KEYWORDS)]).toEqual([1]);
  });

  it('lets the user choose: per transaction, else per payer, else the words', () => {
    const rows = [c(1, 500000, 7, 'Salariu'), c(2, 30000, 7, 'Bonus'), c(3, 9000, 8, 'Salary', 0), c(4, 9000, 9, 'gift', 1), c(5, 100, 7, '', null, 'refund')];
    expect([...findIncome(rows, DEFAULT_INCOME_KEYWORDS, new Map([[7, true]]))]).toEqual([1, 2, 4]);
    expect([...findIncome(rows, DEFAULT_INCOME_KEYWORDS, new Map([[7, false]]))]).toEqual([4]);
  });
});

describe('importing two accounts of one person', () => {
  const statement = (bank: string, owner: string, transactions: Partial<ParsedTransaction>[]): ParsedStatement => ({
    bank,
    currency: 'RON',
    owner,
    periodFrom: '2026-03-01',
    periodTo: '2026-03-31',
    summary: null,
    skipped: [],
    reconciliation: { ok: true, badRows: 0, totals: null, messages: [] },
    transactions: transactions.map((t, i) => ({ date: '2026-03-02', description: '', kind: 'other', amountMinor: 0, feeMinor: 0, balanceAfterMinor: null, externalId: `${bank}-${i}`, details: {}, flag: null, ...t })),
  });

  it('finds a top-up between the accounts: counted by default, left out with the switch, undone by the user', async () => {
    const db = openDb();
    seedCategories(db);
    await importParsed(db, 'a.pdf', 'sha-a', [statement('Alpha Bank', 'POP ION', [
      { kind: 'card_payment', amountMinor: -100000, description: 'Beta', details: { to: 'BETA Dublin, IE' } },
      { kind: 'card_payment', amountMinor: -4550, description: 'Lidl' },
      { kind: 'transfer_in', amountMinor: 600000, description: 'Transfer from ACME SRL', details: { from: 'ACME SRL', reference: 'Salariu martie' } },
    ])], noNetwork);
    const r = await importParsed(db, 'b.pdf', 'sha-b', [statement('Beta', 'Ion Pop', [{ kind: 'topup', amountMinor: 100000, description: 'Apple Pay top-up by *1', date: '2026-03-01' }])], noNetwork);
    expect(r.ownTransfersFound).toBe(1);

    // Everything in the statements counts by default: the money sent to the other account is in its own category.
    let a = analytics(loadState(db));
    expect(a.totalMinor).toBe(104550);
    const ownCat = loadState(db).categories.find((c) => c.slug === 'own-accounts')!.id;
    expect(a.byCategory.find((c) => c.categoryId === ownCat)?.totalMinor).toBe(100000);
    expect(a.income).toMatchObject({ totalMinor: 600000, count: 1 });
    let rows = transactionsList(loadState(db), {}).rows;
    const beta = rows.find((t) => t.description === 'Beta')!;
    expect(beta.ownTransfer).toEqual({ pairId: expect.any(Number), account: 'Beta RON', counted: true });
    expect(beta.countedMinor).toBe(100000);
    expect(rows.find((t) => t.description.startsWith('Transfer from ACME'))).toMatchObject({ income: true, canBeIncome: true });

    // The user can exclude one row like any other...
    db.prepare('UPDATE transactions SET excluded_override = 1 WHERE id = ?').run(beta.id);
    expect(analytics(loadState(db)).totalMinor).toBe(4550);
    db.prepare('UPDATE transactions SET excluded_override = NULL WHERE id = ?').run(beta.id);

    // ...or leave all moves between their accounts out, on both ends.
    setSetting(db, 'count_own_transfers', '0');
    a = analytics(loadState(db));
    expect(a.totalMinor).toBe(4550); // only Lidl
    rows = transactionsList(loadState(db), {}).rows;
    expect(rows.find((t) => t.id === beta.id)).toMatchObject({ ownTransfer: { counted: false }, countedMinor: null });

    // "Not a move between my accounts": an ordinary row again, counted whatever the switch says.
    expect(dismissOwnPair(db, beta.id)).toBe(true);
    a = analytics(loadState(db));
    expect(a.totalMinor).toBe(104550);

    // A destination marked as the user's own account never counts.
    db.prepare("UPDATE merchants SET own_account = 1 WHERE display_name = 'Beta'").run();
    expect(analytics(loadState(db)).totalMinor).toBe(4550);

    // The payer chosen as never income: the salary isn't income any more.
    setSetting(db, 'net_person_transfers', '0');
    db.prepare("UPDATE merchants SET income = 0 WHERE key LIKE 'person:acme%'").run();
    expect(analytics(loadState(db)).income.count).toBe(0);
    db.close();
  });
});
