import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { money, monthLabel } from '../../format';
import type { Analytics, Category } from '../../types';
import { OTHER, seriesFor, seriesIdOf } from './series';

/** Monthly spending stacked by category, same series and colors as the donut. */
export function MonthlyBars({ analytics: a, categories }: { analytics: Analytics; categories: Category[] }) {
  const present = new Set<number>();
  for (const m of a.byMonth) for (const [id, v] of Object.entries(m.byCategory)) if (v > 0) present.add(Number(id));
  const series = seriesFor(categories, present);
  const data = a.byMonth.map((m) => {
    const row: Record<string, number | string> = { month: m.month, total: m.totalMinor };
    for (const s of series) row[`s${s.id}`] = 0;
    for (const [id, v] of Object.entries(m.byCategory)) {
      if (v <= 0) continue;
      const key = `s${seriesIdOf(series, Number(id))}`;
      row[key] = (row[key] as number) + v;
    }
    return row;
  });
  const base = a.baseCurrency;
  if (!data.length) return <p className="text-sm text-ink-2">No spending in this period.</p>;

  return (
    <div>
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2" aria-label="Legend">
        {series.map((s) => (
          <li key={s.id} className="flex items-center gap-1.5">
            <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
            {s.name}
          </li>
        ))}
      </ul>
      <div className="h-72">
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 4 }} barCategoryGap="28%">
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="month" tickFormatter={monthLabel} tick={{ fill: 'var(--ink-2)', fontSize: 12 }} axisLine={{ stroke: 'var(--axis)' }} tickLine={false} />
            <YAxis
              tickFormatter={(v: number) => money(v, null, { whole: true })}
              tick={{ fill: 'var(--ink-2)', fontSize: 12 }}
              axisLine={false}
              tickLine={false}
              width={64}
            />
            <Tooltip
              cursor={{ fill: 'var(--surface-2)' }}
              content={({ active, payload, label }) => {
                if (!active || !payload?.length) return null;
                const row = payload[0].payload as Record<string, number>;
                const parts = series.map((s) => ({ ...s, v: row[`s${s.id}`] ?? 0 })).filter((s) => s.v > 0).sort((x, y) => (x.id === OTHER ? 1 : y.id === OTHER ? -1 : y.v - x.v));
                return (
                  <div className="card px-3 py-2 text-xs shadow-sm">
                    <div className="mb-1 font-medium">
                      {monthLabel(String(label))} · <span className="num">{money(row.total, base)}</span>
                    </div>
                    {parts.map((p) => (
                      <div key={p.id} className="flex items-center gap-2">
                        <span aria-hidden className="h-2 w-2 rounded-sm" style={{ background: p.color }} />
                        <span className="flex-1">{p.name}</span>
                        <span className="num">{money(p.v, base, { whole: true })}</span>
                      </div>
                    ))}
                  </div>
                );
              }}
            />
            {series.map((s, i) => (
              <Bar
                key={s.id}
                dataKey={`s${s.id}`}
                name={s.name}
                stackId="a"
                fill={s.color}
                stroke="var(--surface)"
                strokeWidth={2}
                radius={i === series.length - 1 ? [4, 4, 0, 0] : 0}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
