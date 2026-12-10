import { type ReactNode, useEffect, useState } from 'react';
import type { Range } from '../api';
import type { Category } from '../types';
import { categoryColor } from '../format';

export function Card({ title, action, children, className = '' }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card p-4 ${className}`}>
      {(title || action) && (
        <header className="mb-3 flex items-center justify-between gap-3">
          {title && <h2 className="text-sm font-semibold">{title}</h2>}
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function Banner({ children, tone = 'warn', action }: { children: ReactNode; tone?: 'warn' | 'error' | 'info'; action?: ReactNode }) {
  const cls = tone === 'error' ? 'border-bad text-bad' : tone === 'info' ? 'border-hairline text-ink-2' : 'bg-warn-bg text-warn-ink border-transparent';
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm ${cls}`}>
      <div>{children}</div>
      {action}
    </div>
  );
}

/** The global "money from people counts as paid back" switch. */
export function NetTransfersSwitch({ checked, onChange, compact = false }: { checked: boolean; onChange: (on: boolean) => void; compact?: boolean }) {
  return (
    <label className={`flex cursor-pointer items-start gap-2 ${compact ? 'text-sm' : ''}`}>
      <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Subtract money people sent back
        <span className="block text-xs text-ink-2">
          For when you pay for something and others send you their part. Transfers you receive from people are subtracted from your spending.
        </span>
      </span>
    </label>
  );
}

/** Moves between the user's own imported accounts (e.g. topping up Revolut from BCR): counted like any row, or left out on both ends. */
export function OwnTransfersSwitch({ checked, onChange, compact = false }: { checked: boolean; onChange: (on: boolean) => void; compact?: boolean }) {
  return (
    <label className={`flex cursor-pointer items-start gap-2 ${compact ? 'text-sm' : ''}`}>
      <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Count moves between your own accounts
        <span className="block text-xs text-ink-2">
          Money you send from one of your imported accounts to another (e.g. topping up Revolut from BCR) shows as “Your other accounts”. Turn off to leave both sides out,
          so money isn’t counted when it moves and again when you spend it.
        </span>
      </span>
    </label>
  );
}

export function Swatch({ category }: { category: Category | undefined }) {
  return <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: categoryColor(category) }} />;
}

/** Category dropdown. With `autoLabel`, the empty choice means "let the rules decide". */
export function CategorySelect({
  categories,
  value,
  onChange,
  autoLabel,
  className = '',
  ariaLabel = 'Category',
}: {
  categories: Category[];
  value: number | null;
  onChange: (id: number | null) => void;
  autoLabel?: string;
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <select aria-label={ariaLabel} className={`input max-w-56 ${className}`} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      {autoLabel !== undefined && <option value="">{autoLabel}</option>}
      {categories.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </select>
  );
}

// --- period -----------------------------------------------------------------------------

export type Period = { preset: 'all' } | { preset: 'month'; month: string } | { preset: 'last3' | 'year' | 'last12' } | { preset: 'custom'; from: string; to: string };

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** `end` is the last date with data, so "last 3 months" means the 3 months up to the newest statement. */
export function periodRange(p: Period, end: string | null): Range {
  const last = end ? new Date(`${end}T00:00:00`) : new Date();
  switch (p.preset) {
    case 'all':
      return {};
    case 'month': {
      const [y, m] = p.month.split('-').map(Number);
      return { from: `${p.month}-01`, to: iso(new Date(y, m, 0)) };
    }
    case 'last3':
      return { from: iso(new Date(last.getFullYear(), last.getMonth() - 2, 1)), to: iso(new Date(last.getFullYear(), last.getMonth() + 1, 0)) };
    case 'last12':
      return { from: iso(new Date(last.getFullYear(), last.getMonth() - 11, 1)), to: iso(new Date(last.getFullYear(), last.getMonth() + 1, 0)) };
    case 'year':
      return { from: `${last.getFullYear()}-01-01`, to: `${last.getFullYear()}-12-31` };
    case 'custom':
      return { from: p.from, to: p.to };
  }
}

export function monthsBetween(from: string | null, to: string | null): string[] {
  if (!from || !to) return [];
  const out: string[] = [];
  let [y, m] = from.slice(0, 7).split('-').map(Number);
  const end = to.slice(0, 7);
  for (;;) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    out.push(key);
    if (key >= end) break;
    m++;
    if (m > 12) (m = 1), y++;
  }
  return out.reverse();
}

export function PeriodPicker({ value, onChange, firstDate, lastDate }: { value: Period; onChange: (p: Period) => void; firstDate: string | null; lastDate: string | null }) {
  const months = monthsBetween(firstDate, lastDate);
  const [custom, setCustom] = useState({ from: firstDate ?? '', to: lastDate ?? '' });
  useEffect(() => {
    if (value.preset === 'custom') setCustom({ from: value.from, to: value.to });
  }, [value]);
  const selectValue = value.preset === 'month' ? `month:${value.month}` : value.preset;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label="Period"
        className="input"
        value={selectValue}
        onChange={(e) => {
          const v = e.target.value;
          if (v.startsWith('month:')) onChange({ preset: 'month', month: v.slice(6) });
          else if (v === 'custom') onChange({ preset: 'custom', from: custom.from || firstDate || '', to: custom.to || lastDate || '' });
          else onChange({ preset: v as 'all' | 'last3' | 'last12' | 'year' });
        }}
      >
        <option value="all">All time</option>
        <option value="last3">Last 3 months</option>
        <option value="last12">Last 12 months</option>
        <option value="year">This year</option>
        <optgroup label="Month">
          {months.map((m) => (
            <option key={m} value={`month:${m}`}>
              {new Date(`${m}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}
            </option>
          ))}
        </optgroup>
        <option value="custom">Custom range…</option>
      </select>
      {value.preset === 'custom' && (
        <>
          <input aria-label="From" type="date" className="input" value={custom.from} onChange={(e) => e.target.value && onChange({ preset: 'custom', from: e.target.value, to: custom.to })} />
          <span className="text-ink-2">to</span>
          <input aria-label="To" type="date" className="input" value={custom.to} onChange={(e) => e.target.value && onChange({ preset: 'custom', from: custom.from, to: e.target.value })} />
        </>
      )}
    </div>
  );
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    fn().then(
      (data) => alive && setState({ data, error: null, loading: false }),
      (err: Error) => alive && setState({ data: null, error: err.message, loading: false }),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}
