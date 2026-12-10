import { useState } from 'react';
import { api } from '../api';
import { useApp } from '../App';
import { Banner, Card, useAsync } from '../components/ui';
import { money, shortDate } from '../format';
import type { Group } from '../types';

export function Simplify() {
  const { meta, version, changed } = useApp();
  const list = useAsync(() => api.groups(), [version]);
  const [error, setError] = useState<string | null>(null);
  const active = (list.data ?? []).filter((g) => g.status === 'active');
  const dismissed = (list.data ?? []).filter((g) => g.status === 'dismissed');

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      changed();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">Round trips</h1>
      <p className="max-w-3xl text-sm text-ink-2">
        Money that went out and came back counts only as what’s left. Pairs where you sent someone an amount and got the same amount back within {meta.roundTripWindowDays} day(s)
        are found automatically. To net anything else (a dinner and a friend’s share of it), select the rows on the Transactions page and choose “Simplify into one”.
      </p>
      {error && <Banner tone="error">{error}</Banner>}
      {list.error && <Banner tone="error">{list.error}</Banner>}

      <Card title={`Active (${active.length})`}>
        {active.length === 0 && <p className="text-sm text-ink-2">None yet.</p>}
        <div className="space-y-3">
          {active.map((g) => (
            <GroupRow key={g.id} group={g} base={meta.baseCurrency} action={<button className="btn py-1 text-xs" onClick={() => act(() => api.undoGroup(g.id))}>Undo</button>} />
          ))}
        </div>
      </Card>

      {dismissed.length > 0 && (
        <Card title={`Undone (${dismissed.length})`}>
          <p className="mb-3 text-sm text-ink-2">These count as separate payments again, and won’t be detected again.</p>
          <div className="space-y-3">
            {dismissed.map((g) => (
              <GroupRow key={g.id} group={g} base={meta.baseCurrency} action={<button className="btn py-1 text-xs" onClick={() => act(() => api.restoreGroup(g.id))}>Restore</button>} />
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

function GroupRow({ group: g, base, action }: { group: Group; base: string | null; action: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-hairline p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
        <span>
          <span className="font-medium">Counts as {money(g.netMinor, base)}</span>
          <span className="text-ink-2">
            {' '}
            · out {money(g.outMinor, base)}, back {money(g.inMinor, base)} · {g.source === 'auto' ? 'found automatically' : 'made by you'}
          </span>
        </span>
        {action}
      </div>
      <table className="data">
        <tbody>
          {g.members.map((m) => (
            <tr key={m.id}>
              <td className="num w-32 whitespace-nowrap">{shortDate(m.date)}</td>
              <td>{m.merchant}</td>
              <td className="text-ink-2">
                {m.description}
                {m.sharePercent !== null && <span className="ml-2 rounded bg-surface-2 px-1 text-xs">split · your {m.sharePercent}%</span>}
              </td>
              <td className="num text-right">{money(m.amountMinor, m.currency, { sign: true })}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
