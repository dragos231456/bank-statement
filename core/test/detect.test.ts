import { describe, expect, it } from 'vitest';
import { detectRoundTrips, type DetectTx } from '../src/simplify/detect';

let nextId = 1;
const t = (kind: 'transfer_out' | 'transfer_in', date: string, amount: number, p: Partial<DetectTx> = {}): DetectTx => ({
  id: nextId++,
  date,
  kind,
  amountMinor: kind === 'transfer_out' ? -amount : amount,
  currency: 'RON',
  merchantId: 1,
  ...p,
});

describe('detectRoundTrips', () => {
  it('pairs an outgoing transfer with the same amount back from the same person within the window', () => {
    const a = t('transfer_out', '2026-01-01', 1000);
    const b = t('transfer_in', '2026-01-03', 1000);
    expect(detectRoundTrips([a, b], new Set(), 3)).toEqual([[a.id, b.id]]);
  });

  it('works in either order', () => {
    const b = t('transfer_in', '2026-01-01', 1000);
    const a = t('transfer_out', '2026-01-02', 1000);
    expect(detectRoundTrips([b, a], new Set(), 3)).toEqual([[a.id, b.id]]);
  });

  it('respects the window, the person, the currency and the amount', () => {
    const out = t('transfer_out', '2026-01-01', 1000);
    const txs = [
      out,
      t('transfer_in', '2026-01-05', 1000),
      t('transfer_in', '2026-01-01', 1000, { merchantId: 2 }),
      t('transfer_in', '2026-01-01', 1000, { currency: 'EUR' }),
      t('transfer_in', '2026-01-01', 999),
    ];
    expect(detectRoundTrips(txs, new Set(), 3)).toEqual([]);
  });

  it('matches one to one, closest dates first', () => {
    const o1 = t('transfer_out', '2026-01-01', 500);
    const o2 = t('transfer_out', '2026-01-04', 500);
    const i1 = t('transfer_in', '2026-01-04', 500);
    expect(detectRoundTrips([o1, o2, i1], new Set(), 3)).toEqual([[o2.id, i1.id]]);
  });

  it('skips transactions already in a group, so an undone pair stays undone', () => {
    const a = t('transfer_out', '2026-01-01', 1000);
    const b = t('transfer_in', '2026-01-01', 1000);
    expect(detectRoundTrips([a, b], new Set([a.id]), 3)).toEqual([]);
  });
});
