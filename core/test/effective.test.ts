import { describe, expect, it } from 'vitest';
import { computeSpend, type EffMerchant, type EffTx } from '../src/analytics/effective';

let nextId = 1;
const tx = (p: Partial<EffTx>): EffTx => ({
  id: nextId++,
  date: '2026-01-10',
  kind: 'card_payment',
  baseAmountMinor: -1000,
  merchantId: 1,
  categoryOverrideId: null,
  excludedOverride: null,
  sharePercent: null,
  ...p,
});
const merchants = (...ms: Partial<EffMerchant>[]) => new Map(ms.map((m, i) => [m.id ?? i + 1, { id: i + 1, categoryId: null, excluded: false, ...m }]));
const RULE_CAT = 99;
const run = (txs: EffTx[], ms = merchants({ id: 1 }, { id: 2 }), groups: { id: number; transactionIds: number[] }[] = []) =>
  computeSpend(txs, ms, groups, () => RULE_CAT);
const total = (r: ReturnType<typeof run>) => r.items.filter((i) => !i.excluded).reduce((s, i) => s + i.amountMinor, 0);

describe('computeSpend', () => {
  it('1. money out of card payments, transfers out, ATM, fees and other is spending (fees are already in the amount)', () => {
    const r = run([tx({ kind: 'card_payment' }), tx({ kind: 'transfer_out' }), tx({ kind: 'atm' }), tx({ kind: 'fee' }), tx({ kind: 'other' })]);
    expect(total(r)).toBe(5000);
  });

  it('2. top-ups, exchanges, internal moves and money in are ignored', () => {
    const r = run([
      tx({ kind: 'topup', baseAmountMinor: 5000 }),
      tx({ kind: 'exchange', baseAmountMinor: -5000 }),
      tx({ kind: 'internal', baseAmountMinor: -5000 }),
      tx({ kind: 'transfer_in', baseAmountMinor: 5000 }),
      tx({ kind: 'other', baseAmountMinor: 5000 }),
    ]);
    expect(r.items).toHaveLength(0);
  });

  it('3. a refund is negative spending for its destination and category', () => {
    const r = run([tx({ baseAmountMinor: -2800, merchantId: 2 }), tx({ kind: 'refund', baseAmountMinor: 2800, merchantId: 2 })]);
    expect(r.items.map((i) => i.amountMinor)).toEqual([2800, -2800]);
    expect(total(r)).toBe(0);
  });

  describe('4. round trips', () => {
    it('a full round trip counts as nothing', () => {
      const out = tx({ kind: 'transfer_out', baseAmountMinor: -100000 });
      const back = tx({ kind: 'transfer_in', baseAmountMinor: 100000, date: '2026-01-11' });
      const r = run([out, back], undefined, [{ id: 7, transactionIds: [out.id, back.id] }]);
      expect(r.items).toEqual([expect.objectContaining({ amountMinor: 0, groupId: 7, transactionId: out.id })]);
    });

    it('a partial one counts the net, with the largest outflow’s destination and category', () => {
      const dinner = tx({ kind: 'card_payment', baseAmountMinor: -12000, merchantId: 2, categoryOverrideId: 5 });
      const friend = tx({ kind: 'transfer_in', baseAmountMinor: 6000, merchantId: 1 });
      const r = run([dinner, friend], undefined, [{ id: 1, transactionIds: [dinner.id, friend.id] }]);
      expect(r.items).toEqual([expect.objectContaining({ amountMinor: 6000, merchantId: 2, categoryId: 5, date: dinner.date })]);
    });

    it('never goes below zero', () => {
      const out = tx({ kind: 'transfer_out', baseAmountMinor: -1000 });
      const back = tx({ kind: 'transfer_in', baseAmountMinor: 3000 });
      expect(run([out, back], undefined, [{ id: 1, transactionIds: [out.id, back.id] }]).items[0].amountMinor).toBe(0);
    });
  });

  it('5. the transaction’s exclusion wins over its destination’s', () => {
    const ms = merchants({ id: 1, excluded: true }, { id: 2 });
    const r = run(
      [tx({ merchantId: 1 }), tx({ merchantId: 1, excludedOverride: 0 }), tx({ merchantId: 2 }), tx({ merchantId: 2, excludedOverride: 1 })],
      ms,
    );
    expect(r.items.map((i) => i.excluded)).toEqual([true, false, false, true]);
    expect(total(r)).toBe(2000);
  });

  it('6. category: transaction override, then destination, then rules', () => {
    const ms = merchants({ id: 1, categoryId: 3 }, { id: 2 });
    const r = run([tx({ merchantId: 1, categoryOverrideId: 4 }), tx({ merchantId: 1 }), tx({ merchantId: 2 })], ms);
    expect(r.items.map((i) => i.categoryId)).toEqual([4, 3, RULE_CAT]);
  });

  describe('splits', () => {
    it('counts only the user’s share of a split payment', () => {
      const r = run([tx({ baseAmountMinor: -64190, sharePercent: 50 }), tx({ baseAmountMinor: -9000, sharePercent: 33 })]);
      expect(r.items.map((i) => i.amountMinor)).toEqual([32095, 2970]);
    });

    it('rounds half a cent to the nearest unit', () => {
      expect(run([tx({ baseAmountMinor: -1001, sharePercent: 50 })]).items[0].amountMinor).toBe(501);
    });

    it('applies the share to a refund too', () => {
      const r = run([tx({ baseAmountMinor: -20000, sharePercent: 50 }), tx({ kind: 'refund', baseAmountMinor: 20000, sharePercent: 50 })]);
      expect(total(r)).toBe(0);
    });

    it('nets a group with each member scaled to its share', () => {
      // Hotel paid in full, split 50/50, and the partner sent back their half: nothing left over.
      const hotel = tx({ baseAmountMinor: -100000, sharePercent: 50 });
      const back = tx({ kind: 'transfer_in', baseAmountMinor: 50000, sharePercent: null });
      const r = run([hotel, back], undefined, [{ id: 1, transactionIds: [hotel.id, back.id] }]);
      expect(r.items[0].amountMinor).toBe(0);
    });

    it('still reports a missing rate for a split row without one', () => {
      expect(run([tx({ baseAmountMinor: null, sharePercent: 50 })]).missingRate).toBe(1);
    });
  });

  describe('netting money from people (global switch)', () => {
    const on = (txs: EffTx[], ms = merchants({ id: 1 }, { id: 2 }), groups: { id: number; transactionIds: number[] }[] = []) =>
      computeSpend(txs, ms, groups, () => RULE_CAT, { netPersonTransfers: true });

    it('is off by default: money received from people is ignored', () => {
      expect(total(run([tx({ baseAmountMinor: -12000 }), tx({ kind: 'transfer_in', baseAmountMinor: 6000 })]))).toBe(12000);
    });

    it('when on, subtracts what people sent back, on that person', () => {
      const r = on([tx({ baseAmountMinor: -12000, merchantId: 1 }), tx({ kind: 'transfer_in', baseAmountMinor: 6000, merchantId: 2 })]);
      expect(total(r)).toBe(6000);
      expect(r.items[1]).toMatchObject({ amountMinor: -6000, merchantId: 2, paidBack: true, categoryId: RULE_CAT });
    });

    it('keeps a category set on the incoming transfer, so a refund can go to Restaurants', () => {
      const r = on([tx({ kind: 'transfer_in', baseAmountMinor: 6000, categoryOverrideId: 5 })]);
      expect(r.items[0].categoryId).toBe(5);
    });

    it('never touches top-ups or bank payments in', () => {
      expect(on([tx({ kind: 'topup', baseAmountMinor: 50000 }), tx({ kind: 'other', baseAmountMinor: 50000 })]).items).toHaveLength(0);
    });

    it('excludes money from an excluded person', () => {
      const r = on([tx({ kind: 'transfer_in', baseAmountMinor: 6000, merchantId: 1 })], merchants({ id: 1, excluded: true }));
      expect(r.items[0].excluded).toBe(true);
    });

    it('doesn’t count a transfer twice when it’s already in a round trip', () => {
      const out = tx({ kind: 'transfer_out', baseAmountMinor: -100000 });
      const back = tx({ kind: 'transfer_in', baseAmountMinor: 100000 });
      expect(on([out, back], undefined, [{ id: 1, transactionIds: [out.id, back.id] }]).items.map((i) => i.amountMinor)).toEqual([0]);
    });
  });

  it('leaves out rows without an exchange rate and counts them', () => {
    const r = run([tx({ baseAmountMinor: null }), tx({})]);
    expect(r.missingRate).toBe(1);
    expect(total(r)).toBe(1000);
  });
});
