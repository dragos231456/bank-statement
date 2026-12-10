import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useState } from 'react';
import { api } from '../../api';
import { useApp } from '../../App';
import { money, monthLabel } from '../../format';
import type { Analytics } from '../../types';
import { Card } from '../ui';

/** Salary and other income received in the period, kept apart from spending. One series, one hue. */
export function IncomeCard({ a, keywords, onOpen }: { a: Analytics; keywords: string[]; onOpen: () => void }) {
  const inc = a.income;
  const { changed } = useApp();
  const [showPayers, setShowPayers] = useState(false);
  const base = a.baseCurrency;
  const months = inc.byMonth.length;
  const left = inc.totalMinor - a.totalMinor;
  return (
    <Card
      title="Income"
      action={
        <button className="text-xs text-accent-ink hover:underline" onClick={onOpen}>
          Income transactions →
        </button>
      }
    >
      {inc.count === 0 ? (
        <p className="text-sm text-ink-2">
          No income found in this period. Money received counts as income when you choose its payer below, or when it mentions {keywords.length ? keywords.slice(0, 3).map((k) => `“${k}”`).join(', ') : 'a word you set in Settings'}
          {keywords.length > 3 ? ' or similar words (Settings)' : ''}.
        </p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,260px)_1fr]">
          <div className="space-y-3">
            <div>
              <div className="text-sm text-ink-2">Received</div>
              <div className="text-3xl font-semibold tracking-tight">{money(inc.totalMinor, base, { whole: true })}</div>
            </div>
            <div className="flex gap-8 text-sm">
              {months > 1 && (
                <div>
                  <div className="text-ink-2">Per month</div>
                  <div className="num">{money(Math.round(inc.totalMinor / months), base, { whole: true })}</div>
                </div>
              )}
              <div>
                <div className="text-ink-2">Left after spending</div>
                <div className="num">{money(left, base, { whole: true })}</div>
              </div>
            </div>
            <ul className="space-y-2 text-sm">
              {inc.bySource.map((s) => (
                <li key={s.merchantId}>
                  <div className="truncate" title={s.name}>
                    {s.name}
                  </div>
                  <div className="num text-ink-2">
                    {money(s.totalMinor, base, { whole: true })} · {s.count} {s.count === 1 ? 'payment' : 'payments'}
                  </div>
                </li>
              ))}
            </ul>
            {inc.missingRate > 0 && <p className="text-xs text-bad">{inc.missingRate} payment(s) left out: no exchange rate yet.</p>}
          </div>
          <div className="h-56" role="img" aria-label={`Income per month: ${inc.byMonth.map((m) => `${monthLabel(m.month)} ${money(m.totalMinor, base, { whole: true })}`).join(', ')}`}>
            <ResponsiveContainer>
              <BarChart data={inc.byMonth} margin={{ top: 4, right: 4, bottom: 0, left: 4 }} barCategoryGap="28%">
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis dataKey="month" tickFormatter={monthLabel} tick={{ fill: 'var(--ink-2)', fontSize: 12 }} axisLine={{ stroke: 'var(--axis)' }} tickLine={false} />
                <YAxis tickFormatter={(v: number) => money(v, null, { whole: true })} tick={{ fill: 'var(--ink-2)', fontSize: 12 }} axisLine={false} tickLine={false} width={64} />
                <Tooltip
                  cursor={{ fill: 'var(--surface-2)' }}
                  content={({ active, payload, label }) =>
                    active && payload?.length ? (
                      <div className="card px-3 py-2 text-xs shadow-sm">
                        <div className="font-medium">{monthLabel(String(label))}</div>
                        <div className="num">{money((payload[0].payload as { totalMinor: number }).totalMinor, base)}</div>
                      </div>
                    ) : null
                  }
                />
                <Bar dataKey="totalMinor" name="Income" fill="var(--series-1)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
      {inc.payers.length > 0 && (
        <div className="mt-4 border-t border-hairline pt-3">
          <button className="text-sm text-accent-ink hover:underline" aria-expanded={showPayers} onClick={() => setShowPayers(!showPayers)}>
            {showPayers ? '▾' : '▸'} Choose what is income ({inc.payers.length} {inc.payers.length === 1 ? 'payer' : 'payers'} sent you money)
          </button>
          {showPayers && <Payers payers={inc.payers} base={a.baseCurrency} onChanged={changed} />}
        </div>
      )}
    </Card>
  );
}

type Payer = Analytics['income']['payers'][number];

/** Everyone who sent money, largest first: the user picks income sources. Transactions can still be set one by one. */
function Payers({ payers, base, onChanged }: { payers: Payer[]; base: string | null; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const shown = all ? payers : payers.filter((p, i) => i < 10 || p.choice !== null || p.incomeCount > 0);
  const choose = async (p: Payer, value: string) => {
    try {
      await api.patchMerchant(p.merchantId, { income: value === 'auto' ? null : value === 'yes' });
      setError(null);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="mt-2 space-y-2">
      <p className="text-xs text-ink-2">
        Mark your employer (or anyone who pays you) as income: all money from them counts as income and never as spending or money paid back. “Automatic” counts only
        transfers that mention a salary. Moves between your own accounts are not listed.
      </p>
      {error && <p className="text-xs text-bad">{error}</p>}
      <table className="data">
        <thead>
          <tr>
            <th>Payer</th>
            <th className="text-right">Received</th>
            <th className="text-right">Payments</th>
            <th>Income?</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((p) => (
            <tr key={p.merchantId}>
              <td className="max-w-64 truncate" title={p.name}>
                {p.name}
              </td>
              <td className="num whitespace-nowrap text-right">{money(p.totalMinor, base, { whole: true })}</td>
              <td className="num whitespace-nowrap text-right">
                {p.count}
                {p.months > 1 ? ` in ${p.months} months` : ''}
              </td>
              <td>
                <select
                  aria-label={`Is money from ${p.name} income?`}
                  className="input py-1 text-xs"
                  value={p.choice === null ? 'auto' : p.choice ? 'yes' : 'no'}
                  onChange={(e) => choose(p, e.target.value)}
                >
                  <option value="auto">{p.incomeCount ? `Automatic (${p.incomeCount} of ${p.count} income)` : 'Automatic (not income)'}</option>
                  <option value="yes">Income</option>
                  <option value="no">Never income</option>
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length < payers.length && (
        <button className="text-xs text-accent-ink hover:underline" onClick={() => setAll(true)}>
          Show all {payers.length}
        </button>
      )}
    </div>
  );
}
