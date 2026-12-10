import { Fragment, useMemo, useState } from 'react';
import { api } from '../api';
import { useApp } from '../App';
import { Banner, Card, CategorySelect, PeriodPicker, Swatch, useAsync } from '../components/ui';
import { KIND_LABELS, money, shortDate } from '../format';
import type { Merchant } from '../types';

export function Destinations() {
  const { meta, range, period, setPeriod, version, changed, go } = useApp();
  const list = useAsync(() => api.merchants(range), [range.from, range.to, version]);
  const [q, setQ] = useState('');
  const [onlyUncategorized, setOnlyUncategorized] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [message, setMessage] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  const catById = useMemo(() => new Map(meta.categories.map((c) => [c.id, c])), [meta.categories]);
  const uncategorized = meta.categories.find((c) => c.slug === 'uncategorized')?.id;
  const base = meta.baseCurrency;

  const rows = (list.data ?? []).filter(
    (m) => (!q || m.name.toLowerCase().includes(q.toLowerCase())) && (!onlyUncategorized || (m.categoryId ?? m.ruleCategoryId) === uncategorized),
  );
  const maxTotal = Math.max(1, ...rows.filter((r) => !r.excluded).map((r) => r.totalMinor));

  async function patch(m: Merchant, body: Parameters<typeof api.patchMerchant>[1]) {
    try {
      await api.patchMerchant(m.id, body);
      changed();
    } catch (e) {
      setMessage({ tone: 'error', text: (e as Error).message });
    }
  }

  async function merge(targetId: number) {
    const sources = [...selected].filter((id) => id !== targetId);
    try {
      const r = await api.mergeMerchants(targetId, sources);
      setSelected(new Set());
      setMessage({ tone: 'info', text: `Merged. Future imports of those names land here too.${r.roundTripsFound ? ` ${r.roundTripsFound} new round trip(s) found.` : ''}` });
      changed();
    } catch (e) {
      setMessage({ tone: 'error', text: (e as Error).message });
    }
  }

  const selectedRows = (list.data ?? []).filter((m) => selected.has(m.id));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Destinations</h1>
        <PeriodPicker value={period} onChange={setPeriod} firstDate={meta.firstDate} lastDate={meta.lastDate} />
      </div>
      <p className="text-sm text-ink-2">
        Who your money went to. A category you pick here applies to every payment to this destination in this session. Excluded destinations stay listed but don’t count.
        Mark a destination as <strong className="font-medium text-ink">your account</strong> when it is one of your own accounts (at a bank you didn’t import): money moved there isn’t
        spending. Moves between accounts you imported are found by themselves.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <input aria-label="Search destinations" className="input w-64" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={onlyUncategorized} onChange={(e) => setOnlyUncategorized(e.target.checked)} />
          Only uncategorized
        </label>
      </div>

      {message && (
        <Banner tone={message.tone} action={<button className="btn py-1 text-xs" onClick={() => setMessage(null)}>Dismiss</button>}>
          {message.text}
        </Banner>
      )}

      {selected.size >= 2 && (
        <div className="card sticky top-14 z-10 flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
          <span>{selected.size} selected. Merge them into:</span>
          <select
            aria-label="Merge into"
            className="input"
            defaultValue=""
            onChange={(e) => {
              if (e.target.value) merge(Number(e.target.value));
            }}
          >
            <option value="" disabled>
              Choose the name to keep…
            </option>
            {selectedRows.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <button className="btn" onClick={() => setSelected(new Set())}>
            Clear
          </button>
        </div>
      )}

      <Card>
        {list.error && <Banner tone="error">{list.error}</Banner>}
        {!list.data && !list.error && <p className="text-sm text-ink-2">Loading…</p>}
        {list.data && (
          <div className="overflow-x-auto">
            <table className="data">
              <thead>
                <tr>
                  <th className="w-8">
                    <span className="sr-only">Select</span>
                  </th>
                  <th>Destination</th>
                  <th>Category</th>
                  <th className="text-right">Spent</th>
                  <th className="w-40">Share</th>
                  <th className="text-right">Payments</th>
                  <th>Count it</th>
                  <th>Your account</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => {
                  const effective = catById.get(m.categoryId ?? m.ruleCategoryId);
                  return (
                    <Fragment key={m.id}>
                      <tr className={m.excluded || m.ownAccount ? 'text-ink-2' : ''}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select ${m.name}`}
                            checked={selected.has(m.id)}
                            onChange={() =>
                              setSelected((s) => {
                                const n = new Set(s);
                                if (n.has(m.id)) n.delete(m.id);
                                else n.add(m.id);
                                return n;
                              })
                            }
                          />
                        </td>
                        <td className="max-w-72">
                          <div className="flex items-center gap-2">
                            <button className="truncate text-left font-medium hover:underline" aria-expanded={open === m.id} onClick={() => setOpen(open === m.id ? null : m.id)}>
                              <span aria-hidden className="mr-1 inline-block w-3 text-ink-2">
                                {open === m.id ? '▾' : '▸'}
                              </span>
                              {m.name}
                            </button>
                            {m.isPerson && <span className="rounded bg-surface-2 px-1 text-xs text-ink-2">person</span>}
                            <button
                              className="text-xs text-ink-2 hover:text-ink"
                              title="Rename"
                              onClick={() => {
                                const name = prompt('Name for this destination', m.name);
                                if (name && name.trim() && name !== m.name) patch(m, { displayName: name.trim() });
                              }}
                            >
                              ✎<span className="sr-only">Rename {m.name}</span>
                            </button>
                          </div>
                          {m.lastDate && <div className="pl-4 text-xs text-ink-2">last {shortDate(m.lastDate)}</div>}
                        </td>
                        <td>
                          <div className="flex items-center gap-2">
                            <Swatch category={effective} />
                            <CategorySelect
                              ariaLabel={`Category of ${m.name}`}
                              categories={meta.categories}
                              value={m.categoryId}
                              autoLabel={`Auto: ${catById.get(m.ruleCategoryId)?.name ?? ''}`}
                              onChange={(id) => patch(m, { categoryId: id })}
                              className="py-1 text-xs"
                            />
                          </div>
                        </td>
                        <td className="num whitespace-nowrap text-right">{money(m.totalMinor, base)}</td>
                        <td>
                          {!m.excluded && m.totalMinor < 0 && <span className="text-xs text-ink-2">sent you back more</span>}
                          {!m.excluded && m.totalMinor > 0 && (
                            <div className="flex items-center gap-2" title={`${(m.share * 100).toFixed(1)}% of spending`}>
                              <div className="h-1.5 flex-1 rounded-full bg-surface-2">
                                <div className="h-1.5 rounded-full" style={{ width: `${Math.max(2, (m.totalMinor / maxTotal) * 100)}%`, background: 'var(--series-1)' }} />
                              </div>
                              <span className="num w-12 text-right text-xs text-ink-2">{(m.share * 100).toFixed(1)}%</span>
                            </div>
                          )}
                          {m.excluded && !m.ownAccount && <span className="text-xs">excluded</span>}
                          {m.ownAccount && <span className="text-xs">your account: not spending</span>}
                        </td>
                        <td className="num text-right">{m.count}</td>
                        <td>
                          <label className="flex items-center gap-2 text-sm">
                            <input type="checkbox" checked={!m.excluded} onChange={(e) => patch(m, { excluded: !e.target.checked })} />
                            <span className="sr-only">Count {m.name} in analytics</span>
                            {m.excluded ? 'No' : 'Yes'}
                          </label>
                        </td>
                        <td>
                          <label className="flex items-center gap-2 text-sm" title="One of your own accounts: money moved there is not spending">
                            <input type="checkbox" checked={m.ownAccount} onChange={(e) => patch(m, { ownAccount: e.target.checked })} />
                            <span className="sr-only">{m.name} is one of my accounts</span>
                            {m.ownAccount ? 'Yes' : 'No'}
                          </label>
                        </td>
                      </tr>
                      {open === m.id && (
                        <tr>
                          <td />
                          <td colSpan={7} className="bg-surface-2">
                            <MerchantTransactions merchantId={m.id} onAll={() => go(`#/transactions?merchantId=${m.id}`)} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            {rows.length === 0 && <p className="p-3 text-sm text-ink-2">No destinations in this period.</p>}
          </div>
        )}
      </Card>
    </div>
  );
}

function MerchantTransactions({ merchantId, onAll }: { merchantId: number; onAll: () => void }) {
  const { range, version, meta } = useApp();
  const list = useAsync(() => api.transactions({ ...range, merchantId, limit: 25 }), [merchantId, range.from, range.to, version]);
  if (list.error) return <Banner tone="error">{list.error}</Banner>;
  if (!list.data) return <p className="text-sm text-ink-2">Loading…</p>;
  return (
    <div className="space-y-1 py-1 text-sm">
      {list.data.rows.map((t) => (
        <div key={t.id} className="flex gap-4">
          <span className="num w-28 shrink-0 text-ink-2">{shortDate(t.date)}</span>
          <span className="w-28 shrink-0 text-ink-2">{KIND_LABELS[t.kind]}</span>
          <span className="flex-1 truncate">
            {t.details.reference ?? t.details.to ?? t.details.from ?? t.description}
            {t.sharePercent !== null && <span className="ml-2 rounded bg-surface px-1 text-xs text-ink-2">split · your {t.sharePercent}%</span>}
          </span>
          <span className="num whitespace-nowrap">{money(t.amountMinor, t.currency, { sign: true })}</span>
          <span className="num w-28 whitespace-nowrap text-right text-ink-2">{t.countedMinor !== null ? `counts ${money(t.countedMinor, meta.baseCurrency)}` : ''}</span>
        </div>
      ))}
      {list.data.total > list.data.rows.length && (
        <button className="text-accent-ink hover:underline" onClick={onAll}>
          All {list.data.total} transactions →
        </button>
      )}
    </div>
  );
}
