import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { money } from '../../format';
import type { Analytics, Category } from '../../types';
import { categoryTotals, OTHER, type Series, seriesFor } from './series';

interface Props {
  analytics: Analytics;
  categories: Category[];
  selected: number | null;
  onSelect: (seriesId: number | null) => void;
}

/** Donut of spending by category (<= 9 slices), with the ranked list beside it carrying names and figures. */
export function CategoryDonut({ analytics: a, categories, selected, onSelect }: Props) {
  const positive = a.byCategory.filter((c) => c.totalMinor > 0);
  const series = seriesFor(categories, new Set(positive.map((c) => c.categoryId)));
  const totals = categoryTotals({ ...a, byCategory: positive }, series);
  const total = [...totals.values()].reduce((s, t) => s + t.total, 0);
  const slices = series
    .map((s) => ({ ...s, value: totals.get(s.id)?.total ?? 0, count: totals.get(s.id)?.count ?? 0, members: totals.get(s.id)?.members ?? [] }))
    .filter((s) => s.value > 0);
  const ranked = [...slices].sort((x, y) => (x.id === OTHER ? 1 : y.id === OTHER ? -1 : y.value - x.value));
  const base = a.baseCurrency;

  if (!slices.length) return <p className="text-sm text-ink-2">No spending in this period.</p>;

  return (
    <div className="grid items-center gap-4 md:grid-cols-[220px_1fr]">
      <div className="h-[220px]" role="img" aria-label={`Spending by category: ${ranked.map((s) => `${s.name} ${Math.round((s.value / total) * 100)}%`).join(', ')}`}>
        <ResponsiveContainer>
          <PieChart>
            <Pie
              data={slices}
              dataKey="value"
              nameKey="name"
              innerRadius={62}
              outerRadius={100}
              startAngle={90}
              endAngle={-270}
              stroke="var(--surface)"
              strokeWidth={2}
              isAnimationActive={false}
              onClick={(d: { payload?: Series }) => d.payload && onSelect(selected === d.payload.id ? null : d.payload.id)}
              style={{ cursor: 'pointer' }}
            >
              {slices.map((s) => (
                <Cell key={s.id} fill={s.color} fillOpacity={selected === null || selected === s.id ? 1 : 0.3} />
              ))}
            </Pie>
            <Tooltip
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const s = payload[0].payload as (typeof slices)[number];
                return (
                  <div className="card px-3 py-2 text-xs shadow-sm">
                    <div className="font-medium">{s.name}</div>
                    <div className="num">
                      {money(s.value, base)} · {((s.value / total) * 100).toFixed(1)}%
                    </div>
                    <div className="text-ink-2">{s.count} payments</div>
                    {s.id === OTHER && <div className="mt-1 max-w-48 text-ink-2">{s.members.join(', ')}</div>}
                  </div>
                );
              }}
            />
          </PieChart>
        </ResponsiveContainer>
      </div>
      <ol className="space-y-0.5">
        {ranked.map((s) => {
          const share = s.value / total;
          const active = selected === s.id;
          return (
            <li key={s.id}>
              <button
                className={`grid w-full grid-cols-[12px_1fr_auto_48px] items-center gap-x-3 rounded-md px-2 py-1 text-left text-sm hover:bg-surface-2 ${active ? 'bg-surface-2' : ''}`}
                aria-pressed={active}
                onClick={() => onSelect(active ? null : s.id)}
                title={s.id === OTHER ? s.members.join(', ') : undefined}
              >
                <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
                <span className="truncate">{s.name}</span>
                <span className="num text-right">{money(s.value, base, { whole: true })}</span>
                <span className="num text-right text-xs text-ink-2">{(share * 100).toFixed(1)}%</span>
              </button>
            </li>
          );
        })}
      </ol>
      {a.netPersonTransfers && a.paidBackMinor > 0 && (
        <p className="text-xs text-ink-2 md:col-span-2">
          {money(a.paidBackMinor, base, { whole: true })} sent back by people is subtracted from “{categories.find((k) => k.slug === 'people')?.name ?? 'People'}”{' '}
          {(a.byCategory.find((c) => c.categoryId === categories.find((k) => k.slug === 'people')?.id)?.totalMinor ?? 0) <= 0 ? '(more came back than you sent people, so it has no slice here)' : ''} unless you
          gave those transfers another category.
        </p>
      )}
    </div>
  );
}
