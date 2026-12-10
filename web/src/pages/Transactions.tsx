import { useEffect, useMemo, useState } from 'react';
import { api, type TxQuery } from '../api';
import { useApp } from '../App';
import { Banner, Card, CategorySelect, PeriodPicker, Swatch, useAsync } from '../components/ui';
import { KIND_LABELS, money, shortDate } from '../format';
import type { Transaction } from '../types';

const PAGE = 200;

export function Transactions() {
  const { meta, range, period, setPeriod, version, changed, query, go } = useApp();
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [kind, setKind] = useState('');
  const [view, setView] = useState<'' | 'counted' | 'excluded'>('');
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [message, setMessage] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);

  const categoryId = query.get('categoryId') ? Number(query.get('categoryId')) : undefined;
  const merchantId = query.get('merchantId') ? Number(query.get('merchantId')) : undefined;
  const incomeOnly = query.get('income') === 'only';

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  const filter: TxQuery = {
    ...range,
    categoryId,
    merchantId,
    kind: kind || undefined,
    q: debouncedQ || undefined,
    counted: view === 'counted' ? 'only' : undefined,
    income: incomeOnly ? 'only' : undefined,
    excluded: view === 'excluded' ? 'only' : undefined,
    limit,
  };
  const list = useAsync(() => api.transactions(filter), [JSON.stringify(filter), version]);
  const catById = useMemo(() => new Map(meta.categories.map((c) => [c.id, c])), [meta.categories]);
  const base = meta.baseCurrency;
  const rows = list.data?.rows ?? [];
  const merchantName = merchantId ? rows[0]?.merchant : undefined;

  const setParam = (key: string, value: string | null) => {
    const p = new URLSearchParams(query);
    if (value) p.set(key, value);
    else p.delete(key);
    go(`#/transactions${p.size ? `?${p}` : ''}`);
  };

  async function patch(t: Transaction, body: Parameters<typeof api.patchTransaction>[1]) {
    try {
      await api.patchTransaction(t.id, body);
      changed();
    } catch (e) {
      setMessage({ tone: 'error', text: (e as Error).message });
    }
  }

  async function simplify() {
    try {
      await api.createGroup([...selected]);
      setSelected(new Set());
      setMessage({ tone: 'info', text: 'Simplified: the selected rows now count as one net amount. Undo it under Round trips.' });
      changed();
    } catch (e) {
      setMessage({ tone: 'error', text: (e as Error).message });
    }
  }

  /** Sets the user's share of the given rows; null removes the split. */
  async function markIncome(ids: number[], income: boolean | null) {
    try {
      await api.setIncome(ids, income);
      setSelected(new Set());
      setMessage({
        tone: 'info',
        text: income === null ? 'Back to automatic: income if the payer is an income source or the transfer mentions a salary.' : income ? 'Counted as income.' : 'Not income any more.',
      });
      changed();
    } catch (e) {
      setMessage({ tone: 'error', text: (e as Error).message });
    }
  }

  async function notOwnTransfer(id: number) {
    try {
      await api.dismissOwnPair(id);
      setMessage({ tone: 'info', text: 'Both sides count again, and won’t be paired again in this session.' });
      changed();
    } catch (e) {
      setMessage({ tone: 'error', text: (e as Error).message });
    }
  }

  async function share(ids: number[], percent: number | null) {
    try {
      await api.shareTransactions(ids, percent);
      if (ids.length > 1 || selected.size) setSelected(new Set());
      setMessage({
        tone: 'info',
        text: percent === null ? 'Split removed: the full amount counts again.' : `Split: only your ${percent}% counts in the analytics.`,
      });
      changed();
    } catch (e) {
      setMessage({ tone: 'error', text: (e as Error).message });
    }
  }

  function askShare() {
    const answer = prompt('Your share of these payments, in percent (e.g. 33 when split three ways):', '50');
    if (answer === null) return;
    const percent = Number(answer.replace('%', '').trim());
    if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
      setMessage({ tone: 'error', text: 'Enter a whole number from 1 to 100.' });
      return;
    }
    share([...selected], percent);
  }

  const toggle = (id: number) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const selectedRows = rows.filter((r) => selected.has(r.id));
  const selectedNet = selectedRows.reduce((s, r) => s + (r.baseAmountMinor ?? 0), 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Transactions</h1>
        <PeriodPicker value={period} onChange={setPeriod} firstDate={meta.firstDate} lastDate={meta.lastDate} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Search" className="input w-64" placeholder="Search description, destination, reference…" value={q} onChange={(e) => setQ(e.target.value)} />
        <CategorySelect categories={meta.categories} value={categoryId ?? null} onChange={(id) => setParam('categoryId', id ? String(id) : null)} autoLabel="All categories" />
        <select aria-label="Type" className="input" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">All types</option>
          {meta.kinds.map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </select>
        <select aria-label="Show" className="input" value={view} onChange={(e) => setView(e.target.value as typeof view)}>
          <option value="">All rows</option>
          <option value="counted">Counted as spending</option>
          <option value="excluded">Excluded</option>
        </select>
        {incomeOnly && (
          <button className="btn" onClick={() => setParam('income', null)}>
            Income only ✕
          </button>
        )}
        {merchantId && (
          <button className="btn" onClick={() => setParam('merchantId', null)}>
            Destination: {merchantName ?? merchantId} ✕
          </button>
        )}
      </div>

      {message && (
        <Banner tone={message.tone} action={<button className="btn py-1 text-xs" onClick={() => setMessage(null)}>Dismiss</button>}>
          {message.text}
        </Banner>
      )}

      {selected.size > 0 && (
        <div className="card sticky top-14 z-10 flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
          <span>
            {selected.size} selected · net <span className="num font-medium">{money(selectedNet, base, { sign: true })}</span>
          </span>
          <button className="btn btn-primary" onClick={simplify} disabled={selected.size < 2}>
            Simplify into one
          </button>
          <span className="h-5 w-px bg-hairline" aria-hidden />
          <button className="btn" onClick={() => share([...selected], 50)} title="Only half of each selected payment counts, e.g. a hotel you paid 50/50">
            Split 50/50
          </button>
          <button className="btn" onClick={askShare}>
            Other share…
          </button>
          {selectedRows.some((r) => r.sharePercent !== null) && (
            <button className="btn" onClick={() => share([...selected], null)}>
              Remove split
            </button>
          )}
          {selectedRows.some((r) => r.canBeIncome) && (
            <>
              <span className="h-5 w-px bg-hairline" aria-hidden />
              <button className="btn" onClick={() => markIncome(selectedRows.filter((r) => r.canBeIncome).map((r) => r.id), true)} title="Money received that is income, e.g. salary">
                Income
              </button>
              <button className="btn" onClick={() => markIncome(selectedRows.filter((r) => r.canBeIncome).map((r) => r.id), false)}>
                Not income
              </button>
              {selectedRows.some((r) => r.incomeOverride !== null) && (
                <button className="btn" onClick={() => markIncome(selectedRows.filter((r) => r.incomeOverride !== null).map((r) => r.id), null)}>
                  Income: automatic
                </button>
              )}
            </>
          )}
          <button className="btn" onClick={() => setSelected(new Set())}>
            Clear
          </button>
          <span className="w-full text-xs text-ink-2">
            Simplify: counts what’s left after money that came back (a dinner minus what a friend sent you). Split: counts only your share of each payment (a hotel paid 50/50).
            Income: money received that you earned (salary, bonus); it is shown apart and never counts as spending.
          </span>
        </div>
      )}

      <Card>
        {list.error && <Banner tone="error">{list.error}</Banner>}
        <p className="mb-2 text-sm text-ink-2">{list.data ? `${list.data.total} transactions` : 'Loading…'}</p>
        <div className="overflow-x-auto">
          <table className="data">
            <thead>
              <tr>
                <th className="w-8">
                  <span className="sr-only">Select</span>
                </th>
                <th>Date</th>
                <th>Destination</th>
                <th>Type</th>
                <th>Category</th>
                <th className="text-right">Amount</th>
                <th className="text-right">Counted</th>
                <th>In analytics</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const muted = t.amountMinor > 0 && t.kind !== 'refund';
                // Top-ups, exchanges, moves between own accounts and income never count, so category and exclusion don't apply.
                const neverSpending = t.income || (t.ownTransfer !== null && !t.ownTransfer.counted) || t.kind === 'topup' || t.kind === 'exchange' || t.kind === 'internal';
                return (
                  <tr key={t.id} className={muted ? 'text-ink-2' : ''}>
                    <td>
                      <input type="checkbox" aria-label={`Select ${t.description}`} checked={selected.has(t.id)} onChange={() => toggle(t.id)} />
                    </td>
                    <td className="num whitespace-nowrap">{shortDate(t.date)}</td>
                    <td className="max-w-72">
                      <button className="block max-w-full truncate text-left hover:underline" title={`${t.description}${t.details.to ? ` · ${t.details.to}` : ''}`} onClick={() => setParam('merchantId', String(t.merchantId))}>
                        {t.merchant}
                      </button>
                      <div className="truncate text-xs text-ink-2">{t.details.reference ?? t.details.to ?? t.details.from ?? ''}</div>
                      <div className="flex flex-wrap gap-1 text-xs empty:hidden">
                        {t.group && (
                          <a href="#/simplify" className="rounded bg-surface-2 px-1 text-ink-2">
                            {t.group.status === 'active' ? 'round trip' : 'round trip (undone)'}
                          </a>
                        )}
                        {t.income && <span className="rounded bg-surface-2 px-1 text-ink">income</span>}
                        {t.ownTransfer && (
                          <span className="inline-flex items-center gap-1 rounded bg-surface-2 px-1 text-ink" title="A move between your own accounts: neither side counts">
                            {t.ownTransfer.pairId !== null ? `between your accounts · ${t.ownTransfer.account}` : 'your account'}
                            {t.ownTransfer.pairId !== null && (
                              <button className="text-ink-2 hover:text-ink" title="Not a move between my accounts" onClick={() => notOwnTransfer(t.id)}>
                                ✕<span className="sr-only">Not a move between my accounts: {t.description}</span>
                              </button>
                            )}
                          </span>
                        )}
                        {t.sharePercent !== null && (
                          <span className="inline-flex items-center gap-1 rounded bg-surface-2 px-1 text-ink">
                            split · your {t.sharePercent}%
                            <button className="text-ink-2 hover:text-ink" title="Remove split" onClick={() => share([t.id], null)}>
                              ✕<span className="sr-only">Remove split of {t.description}</span>
                            </button>
                          </span>
                        )}
                        {t.flag && <span className="text-bad" title={t.flag}>⚠ balance</span>}
                      </div>
                    </td>
                    <td className="whitespace-nowrap">{KIND_LABELS[t.kind]}</td>
                    <td>
                      {neverSpending ? (
                        <span className="text-xs text-ink-2">{t.ownTransfer && !t.ownTransfer.counted ? 'Between your accounts' : t.income ? 'Income, not spending' : 'Not spending'}</span>
                      ) : (
                      <div className="flex items-center gap-2">
                        <Swatch category={catById.get(t.categoryId)} />
                        <CategorySelect
                          ariaLabel={`Category of ${t.description}`}
                          categories={meta.categories}
                          value={t.categoryOverrideId}
                          autoLabel={`Auto: ${catById.get(t.autoCategoryId)?.name ?? ''}`}
                          onChange={(id) => patch(t, { categoryOverrideId: id })}
                          className="py-1 text-xs"
                        />
                      </div>
                      )}
                    </td>
                    <td className="num whitespace-nowrap text-right">
                      {money(t.amountMinor, t.currency, { sign: true })}
                      {t.details.original && t.kind !== 'exchange' && <div className="text-xs text-ink-2">{money(t.details.original.minor, t.details.original.currency)}</div>}
                      {t.currency !== base && t.baseAmountMinor !== null && <div className="text-xs text-ink-2">≈ {money(t.baseAmountMinor, base)}</div>}
                      {t.feeMinor > 0 && <div className="text-xs text-ink-2">incl. fee {money(t.feeMinor, t.currency)}</div>}
                      {t.sharePercent !== null && t.baseAmountMinor !== null && (
                        <div className="text-xs font-medium">
                          your {t.sharePercent}%: {money(Math.sign(t.baseAmountMinor) * Math.round((Math.abs(t.baseAmountMinor) * t.sharePercent) / 100), base, { sign: true })}
                        </div>
                      )}
                    </td>
                    <td className="num whitespace-nowrap text-right">{t.countedMinor !== null ? money(t.countedMinor, base) : <span className="text-ink-2">—</span>}</td>
                    <td>
                      {!neverSpending && (
                      <select
                        aria-label={`Include ${t.description}`}
                        className="input py-1 text-xs"
                        value={t.excludedOverride === null ? '' : String(t.excludedOverride)}
                        onChange={(e) => patch(t, { excludedOverride: e.target.value === '' ? null : (Number(e.target.value) as 0 | 1) })}
                      >
                        <option value="">{t.excludedOverride === null && t.excluded ? 'Excluded (destination)' : 'Included (destination)'}</option>
                        <option value="1">Always exclude</option>
                        <option value="0">Always include</option>
                      </select>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {list.data && list.data.total > rows.length && (
          <div className="mt-3 text-center">
            <button className="btn" onClick={() => setLimit((l) => l + PAGE)}>
              Show more ({list.data.total - rows.length} left)
            </button>
          </div>
        )}
      </Card>
    </div>
  );
}
