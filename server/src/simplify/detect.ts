export interface DetectTx {
  id: number;
  date: string;
  kind: string;
  amountMinor: number;
  currency: string;
  merchantId: number;
}

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY;

/**
 * Round trips: money sent to someone who sends the same amount back within `windowDays` (either order).
 * Same destination, same currency, equal amount. One-to-one, closest dates first. Transactions already
 * in a group (active or dismissed) are never matched, so an undone pair isn't found again.
 */
export function detectRoundTrips(txs: DetectTx[], inAnyGroup: Set<number>, windowDays: number): [number, number][] {
  const free = txs.filter((t) => !inAnyGroup.has(t.id));
  const outs = free.filter((t) => t.kind === 'transfer_out' && t.amountMinor < 0);
  const ins = free.filter((t) => t.kind === 'transfer_in' && t.amountMinor > 0);
  const candidates: { out: DetectTx; in: DetectTx; days: number }[] = [];
  for (const o of outs) {
    for (const i of ins) {
      if (i.merchantId !== o.merchantId || i.currency !== o.currency || i.amountMinor !== -o.amountMinor) continue;
      const days = daysBetween(o.date, i.date);
      if (days <= windowDays) candidates.push({ out: o, in: i, days });
    }
  }
  candidates.sort((a, b) => a.days - b.days || a.out.id - b.out.id || a.in.id - b.in.id);
  const used = new Set<number>();
  const pairs: [number, number][] = [];
  for (const c of candidates) {
    if (used.has(c.out.id) || used.has(c.in.id)) continue;
    used.add(c.out.id);
    used.add(c.in.id);
    pairs.push([c.out.id, c.in.id]);
  }
  return pairs;
}
