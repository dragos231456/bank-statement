import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from './api';
import { Banner, type Period, periodRange } from './components/ui';
import { Dashboard } from './pages/Dashboard';
import { Destinations } from './pages/Destinations';
import { Import } from './pages/Import';
import { Settings } from './pages/Settings';
import { Simplify } from './pages/Simplify';
import { Transactions } from './pages/Transactions';
import type { Meta } from './types';

const PAGES = [
  { path: 'dashboard', label: 'Dashboard' },
  { path: 'destinations', label: 'Destinations' },
  { path: 'transactions', label: 'Transactions' },
  { path: 'simplify', label: 'Round trips' },
  { path: 'import', label: 'Import' },
  { path: 'settings', label: 'Settings' },
] as const;

export interface AppCtx {
  meta: Meta;
  /** Re-reads categories, currencies and counts after a change that affects them. */
  refreshMeta: () => void;
  period: Period;
  setPeriod: (p: Period) => void;
  range: { from?: string; to?: string };
  /** Bumped after any change to data, so pages reload. */
  version: number;
  changed: () => void;
  go: (hash: string) => void;
  query: URLSearchParams;
}

const Ctx = createContext<AppCtx | null>(null);
export const useApp = () => useContext(Ctx)!;

function readHash() {
  const [path, q] = location.hash.replace(/^#\/?/, '').split('?');
  return { path: path || 'dashboard', query: new URLSearchParams(q ?? '') };
}

export function App() {
  const [route, setRoute] = useState(readHash);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [period, setPeriodState] = useState<Period>({ preset: 'all' });
  const [version, setVersion] = useState(0);
  const [theme, setTheme] = useState<string>(() => localStorage.getItem('theme') ?? 'system');

  const refreshMeta = useCallback(() => {
    api.meta().then(
      (m) => {
        setMeta(m);
        setMetaError(null);
      },
      (e: Error) => setMetaError(e.message),
    );
  }, []);
  useEffect(refreshMeta, [refreshMeta]);
  useEffect(() => {
    const on = () => setRoute(readHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    if (theme === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);

  const setPeriod = setPeriodState;

  if (!meta) {
    return <div className="p-8 text-ink-2">{metaError ? <Banner tone="error">Can’t reach the server: {metaError}</Banner> : 'Loading…'}</div>;
  }

  const ctx: AppCtx = {
    meta,
    refreshMeta,
    period,
    setPeriod,
    range: periodRange(period, meta.lastDate),
    version,
    changed: () => {
      setVersion((v) => v + 1);
      refreshMeta();
    },
    go: (hash) => {
      location.hash = hash;
    },
    query: route.query,
  };
  const empty = meta.transactions === 0 && route.path !== 'import' && route.path !== 'settings';

  return (
    <Ctx.Provider value={ctx}>
      <div className="min-h-full">
        <header className="sticky top-0 z-10 border-b border-hairline bg-surface">
          <div className="mx-auto flex max-w-7xl items-center gap-6 px-4">
            <a href="#/dashboard" className="py-3 text-sm font-semibold">
              Spend Analytics
            </a>
            <nav className="flex gap-1 overflow-x-auto">
              {PAGES.map((p) => (
                <a
                  key={p.path}
                  href={`#/${p.path}`}
                  aria-current={route.path === p.path ? 'page' : undefined}
                  className={`whitespace-nowrap border-b-2 px-3 py-3 text-sm ${route.path === p.path ? 'border-accent font-medium text-ink' : 'border-transparent text-ink-2 hover:text-ink'}`}
                >
                  {p.label}
                </a>
              ))}
            </nav>
            <span className="ml-auto hidden whitespace-nowrap text-xs text-ink-2 lg:inline" title="Your statements live only in this tab, in memory. Nothing is written to disk.">
              Nothing is saved: closing or reloading this tab deletes everything
            </span>
            <select aria-label="Theme" className="input py-1 text-xs" value={theme} onChange={(e) => setTheme(e.target.value)}>
              <option value="system">System theme</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-4 py-6">
          {empty ? (
            <div className="card mx-auto max-w-lg p-8 text-center">
              <h1 className="text-lg font-semibold">No statements in this tab</h1>
              <p className="mt-2 text-sm text-ink-2">
                Import your statements (PDF or CSV, all at once) to see where your money goes. They stay in this tab only: closing or reloading it deletes them.
              </p>
              <a href="#/import" className="btn btn-primary mt-4 inline-block">
                Import statements
              </a>
            </div>
          ) : (
            <Page path={route.path} />
          )}
        </main>
      </div>
    </Ctx.Provider>
  );
}

function Page({ path }: { path: string }) {
  switch (path) {
    case 'destinations':
      return <Destinations />;
    case 'transactions':
      return <Transactions />;
    case 'simplify':
      return <Simplify />;
    case 'import':
      return <Import />;
    case 'settings':
      return <Settings />;
    default:
      return <Dashboard />;
  }
}
