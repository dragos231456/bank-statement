import { useMemo, useState } from 'react';
import { api } from '../api';
import { useApp } from '../App';
import { CategoryDonut } from '../components/charts/CategoryDonut';
import { IncomeCard } from '../components/charts/IncomeCard';
import { MonthlyBars } from '../components/charts/MonthlyBars';
import { OTHER, seriesFor, seriesIdOf } from '../components/charts/series';
import { Banner, Card, NetTransfersSwitch, OwnTransfersSwitch, PeriodPicker, Swatch, useAsync } from '../components/ui';
import { money, shortDate } from '../format';
import type { Analytics } from '../types';

export function Dashboard() {
  const { meta, range, period, setPeriod, version, changed, go } = useApp();
  const data = useAsync(() => api.analytics(range), [range.from, range.to, version]);
  const [selected, setSelected] = useState<number | null>(null);
  const [fxBusy, setFxBusy] = useState(false);
  const catById = useMemo(() => new Map(meta.categories.map((c) => [c.id, c])), [meta.categories]);
  const a = data.data;
  const base = meta.baseCurrency;

  async function setNetting(on: boolean) {
    await api.saveSettings({ netPersonTransfers: on });
    changed();
  }

  async function setOwnTransfers(on: boolean) {
    await api.saveSettings({ countOwnTransfers: on });
    changed();
  }

  async function retryFx() {
    setFxBusy(true);
    try {
      await api.refreshFx();
      changed();
    } finally {
      setFxBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Where your money went</h1>
        <PeriodPicker value={period} onChange={setPeriod} firstDate={meta.firstDate} lastDate={meta.lastDate} />
      </div>

      {data.error && <Banner tone="error">{data.error}</Banner>}
      {a && a.missingRate > 0 && (
        <Banner
          action={
            <button className="btn py-1 text-xs" disabled={fxBusy} onClick={retryFx}>
              {fxBusy ? 'Fetching…' : 'Retry'}
            </button>
          }
        >
          {a.missingRate} payment(s) aren’t in the totals because their exchange rate couldn’t be fetched.
        </Banner>
      )}
      {a && <ExchangeNotice a={a} />}

      {a && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <Hero a={a} />
            <div className="max-w-sm space-y-2">
              <NetTransfersSwitch compact checked={meta.netPersonTransfers} onChange={setNetting} />
              <OwnTransfersSwitch compact checked={meta.countOwnTransfers} onChange={setOwnTransfers} />
            </div>
          </div>
          <div className="grid gap-6 lg:grid-cols-5">
            <Card title="By category" className="lg:col-span-3" action={<span className="text-xs text-ink-2">Click a category to see its destinations</span>}>
              <CategoryDonut analytics={a} categories={meta.categories} selected={selected} onSelect={setSelected} />
            </Card>
            <Card
              className="lg:col-span-2"
              title={selected === null ? 'Top destinations' : `${selected === OTHER ? 'Other categories' : catById.get(selected)?.name}: destinations`}
              action={
                selected !== null && (
                  <button className="text-xs text-accent-ink hover:underline" onClick={() => setSelected(null)}>
                    Show all
                  </button>
                )
              }
            >
              <TopDestinations a={a} categoryFilter={selected} onOpen={(id) => go(`#/transactions?merchantId=${id}`)} />
              {selected !== null && selected !== OTHER && (
                <button className="mt-3 text-sm text-accent-ink hover:underline" onClick={() => go(`#/transactions?categoryId=${selected}`)}>
                  All {catById.get(selected)?.name} transactions →
                </button>
              )}
            </Card>
          </div>

          <Card title="Spending per month">
            <MonthlyBars analytics={a} categories={meta.categories} />
          </Card>

          <IncomeCard a={a} keywords={meta.incomeKeywords} onOpen={() => go('#/transactions?income=only')} />

          <Card title="Largest payments">
            <table className="data">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Destination</th>
                  <th>Category</th>
                  <th className="text-right">Counted</th>
                </tr>
              </thead>
              <tbody>
                {a.largest.map((l) => (
                  <tr key={l.transactionId}>
                    <td className="num whitespace-nowrap">{shortDate(l.date)}</td>
                    <td>
                      <button className="hover:underline" onClick={() => go(`#/transactions?merchantId=${l.merchantId}`)}>
                        {l.merchant}
                      </button>
                      {l.groupId && <span className="ml-2 rounded bg-surface-2 px-1 text-xs text-ink-2">net of round trip</span>}
                    </td>
                    <td>
                      <span className="flex items-center gap-2">
                        <Swatch category={catById.get(l.categoryId)} />
                        {catById.get(l.categoryId)?.name}
                      </span>
                    </td>
                    <td className="num text-right">{money(l.amountMinor, base)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </div>
  );
}

function Hero({ a }: { a: Analytics }) {
  const base = a.baseCurrency;
  const prev = a.previous;
  const delta = prev && prev.totalMinor > 0 ? (a.totalMinor - prev.totalMinor) / prev.totalMinor : null;
  const months = a.byMonth.length;
  return (
    <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
      <div>
        <div className="text-sm text-ink-2">Spent{a.from && a.to ? ` ${shortDate(a.from)} – ${shortDate(a.to)}` : ' (all time)'}</div>
        <div className="text-5xl font-semibold tracking-tight">{money(a.totalMinor, base)}</div>
      </div>
      {delta !== null && prev && (
        <div className="text-sm">
          <div className="text-ink-2">vs previous period</div>
          <div>
            <span aria-hidden>{delta >= 0 ? '▲' : '▼'}</span> {Math.abs(delta * 100).toFixed(0)}% {delta >= 0 ? 'more' : 'less'}{' '}
            <span className="text-ink-2">({money(prev.totalMinor, base, { whole: true })})</span>
          </div>
        </div>
      )}
      {months > 1 && (
        <div className="text-sm">
          <div className="text-ink-2">Per month</div>
          <div className="num">{money(Math.round(a.totalMinor / months), base, { whole: true })}</div>
        </div>
      )}
      <div className="text-sm">
        <div className="text-ink-2">Payments</div>
        <div className="num">{a.count}</div>
      </div>
      {a.netPersonTransfers && a.paidBackMinor !== 0 && (
        <div className="text-sm">
          <div className="text-ink-2">Paid back by people</div>
          <div className="num">{money(-a.paidBackMinor, base, { whole: true })}</div>
        </div>
      )}
      {a.excludedTotalMinor !== 0 && (
        <div className="text-sm">
          <div className="text-ink-2">Excluded</div>
          <div className="num text-ink-2">{money(a.excludedTotalMinor, base, { whole: true })}</div>
        </div>
      )}
    </div>
  );
}

function TopDestinations({ a, categoryFilter, onOpen }: { a: Analytics; categoryFilter: number | null; onOpen: (merchantId: number) => void }) {
  const { meta } = useApp();
  const series = seriesFor(meta.categories, new Set(a.byCategory.filter((c) => c.totalMinor > 0).map((c) => c.categoryId)));
  const rows = a.byMerchant.filter((m) => m.totalMinor > 0 && (categoryFilter === null || seriesIdOf(series, m.categoryId) === categoryFilter)).slice(0, 10);
  const max = Math.max(1, ...rows.map((r) => r.totalMinor));
  if (!rows.length) return <p className="text-sm text-ink-2">Nothing here.</p>;
  return (
    <ol className="space-y-2">
      {rows.map((m) => (
        <li key={m.merchantId}>
          <button className="block w-full text-left" onClick={() => onOpen(m.merchantId)}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="truncate hover:underline">{m.name}</span>
              <span className="num shrink-0">{money(m.totalMinor, a.baseCurrency, { whole: true })}</span>
            </div>
            <div className="mt-1 h-1.5 rounded-full bg-surface-2">
              <div className="h-1.5 rounded-full" style={{ width: `${Math.max(2, (m.totalMinor / max) * 100)}%`, background: 'var(--series-1)' }} />
            </div>
          </button>
        </li>
      ))}
    </ol>
  );
}

function ExchangeNotice({ a }: { a: Analytics }) {
  const missing = a.exchanges.filter((e) => !e.statementImported && e.outMinor > 0);
  if (!missing.length) return null;
  return (
    <Banner tone="info" action={<a href="#/import" className="btn py-1 text-xs">Import</a>}>
      {missing.map((e) => `${money(e.outMinor, a.baseCurrency, { whole: true })} was exchanged to ${e.currency}`).join(' and ')} in this period. Exchanges aren’t spending; what you spent
      from those accounts shows up once you import their statements too.
    </Banner>
  );
}
