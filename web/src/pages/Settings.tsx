import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { useApp } from '../App';
import { Banner, Card, CategorySelect, NetTransfersSwitch, OwnTransfersSwitch, Swatch, useAsync } from '../components/ui';
import type { Category } from '../types';

const COMMON_CURRENCIES = ['RON', 'EUR', 'USD', 'GBP', 'HUF', 'CHF', 'PLN'];

export function Settings() {
  const { meta, changed, version } = useApp();
  const rules = useAsync(() => api.rules(), [version]);
  const [message, setMessage] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  const [windowDays, setWindowDays] = useState(meta.roundTripWindowDays);
  const [newCat, setNewCat] = useState('');
  const [incomeText, setIncomeText] = useState(meta.incomeKeywords.join(', '));
  useEffect(() => setIncomeText(meta.incomeKeywords.join(', ')), [meta.incomeKeywords]);
  const [rule, setRule] = useState<{ pattern: string; categoryId: number | null }>({ pattern: '', categoryId: null });
  const catById = useMemo(() => new Map(meta.categories.map((c) => [c.id, c])), [meta.categories]);
  useEffect(() => setWindowDays(meta.roundTripWindowDays), [meta.roundTripWindowDays]);

  const currencies = [...new Set([...meta.currencies, ...COMMON_CURRENCIES, meta.baseCurrency ?? 'RON'])];
  const userRules = (rules.data ?? []).filter((r) => r.source === 'user');
  const builtinRules = (rules.data ?? []).filter((r) => r.source === 'builtin');

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setMessage(null);
    try {
      await fn();
      if (ok) setMessage({ tone: 'info', text: ok });
      changed();
    } catch (e) {
      setMessage({ tone: 'error', text: (e as Error).message });
    }
  }

  return (
    <div className="max-w-3xl space-y-6">
      <h1 className="text-xl font-semibold">Settings</h1>
      {message && <Banner tone={message.tone}>{message.text}</Banner>}

      <Card title="Main currency">
        <p className="mb-3 text-sm text-ink-2">
          Every amount is converted into this currency with the ECB rate of its day, so statements in different currencies add up. Original amounts stay visible.
        </p>
        <select
          aria-label="Main currency"
          className="input"
          value={meta.baseCurrency ?? ''}
          onChange={(e) => act(() => api.saveSettings({ baseCurrency: e.target.value }), `Amounts are now shown in ${e.target.value}.`)}
        >
          {!meta.baseCurrency && <option value="">Set on first import</option>}
          {currencies.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </Card>

      <Card title="Your personal rules">
        {meta.personal.error && <Banner tone="error">{meta.personal.error}</Banner>}
        {meta.personal.found ? (
          <ul className="space-y-1 text-sm">
            <li>{meta.personal.categoryWords} category words</li>
            <li>Income sources: {meta.personal.incomeSources.join(', ') || 'none'}</li>
            <li>Your own accounts: {meta.personal.ownAccounts.join(', ') || 'none'}</li>
            <li>Left out of the analytics: {meta.personal.exclude.join(', ') || 'none'}</li>
          </ul>
        ) : (
          <p className="text-sm text-ink-2">None loaded in this tab.</p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <label className="btn cursor-pointer">
            {meta.personal.found ? 'Load another personal.json' : 'Load personal.json'}
            <input
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) act(() => api.loadPersonal(file), `${file.name} applied: to what is imported now and to every import after, until this tab closes.`);
              }}
            />
          </label>
          {meta.personal.found && (
            <button className="btn" onClick={() => act(() => api.clearPersonal(), 'Forgotten: the next import starts without them.')}>
              Forget them
            </button>
          )}
        </div>
        <p className="mt-2 text-xs text-ink-2">
          Rules that are yours (your shops’ categories, your employer, your other accounts) go in a <code>personal.json</code> you keep on your computer; start from{' '}
          <code>personal.example.json</code> in the app’s repository. Drop it in with your statements on the Import page, or load it here. It stays in this tab only: it is
          never uploaded or saved, so give it again after closing the tab.
        </p>
      </Card>

      <Card title="Words that mark income">
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            act(
              () => api.saveSettings({ incomeKeywords: incomeText.split(',').map((k) => k.trim()).filter(Boolean) }),
              'Saved. Money received that mentions one of these words counts as income, unless you chose otherwise for its payer.',
            );
          }}
        >
          <input aria-label="Words that mark income" className="input flex-1" placeholder="e.g. salary, salariu, your employer's name" value={incomeText} onChange={(e) => setIncomeText(e.target.value)} />
          <button className="btn" type="submit">
            Save
          </button>
        </form>
        <p className="mt-2 text-xs text-ink-2">
          Comma-separated. Money received whose payer, description or reference contains one of these words is income: shown in the Income card, never counted as
          spending or as money paid back. The simplest way to set income is to choose your employer in the Income card on the Dashboard (“Choose what is income”), or
          to select transactions and press Income.
        </p>
      </Card>

      <Card title="Moves between your accounts">
        <OwnTransfersSwitch checked={meta.countOwnTransfers} onChange={(on) => act(() => api.saveSettings({ countOwnTransfers: on }))} />
        <p className="mt-2 text-xs text-ink-2">
          Found by matching money leaving one imported account with the same amount arriving in another within 3 days. Either way every row stays on the Transactions page;
          exclude single rows there, or a whole destination (e.g. “Revolut”) on the Destinations page. ✕ on a row’s “between your accounts” badge says it isn’t one.
        </p>
      </Card>

      <Card title="Money from people">
        <NetTransfersSwitch checked={meta.netPersonTransfers} onChange={(on) => act(() => api.saveSettings({ netPersonTransfers: on }))} />
        <p className="mt-2 text-xs text-ink-2">
          Bank payments in and top-ups never count. Exclude a person on the Destinations page to leave their transfers out both ways, or give a transfer a category (e.g. Restaurants) to
          subtract it there.
        </p>
      </Card>

      <Card title="Round trips">
        <form
          className="flex flex-wrap items-center gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            act(async () => {
              const r = await api.saveSettings({ roundTripWindowDays: windowDays });
              setMessage({ tone: 'info', text: `Saved.${r.roundTripsFound ? ` ${r.roundTripsFound} new round trip(s) found.` : ''}` });
            });
          }}
        >
          <label htmlFor="window">Money sent and the same amount sent back within</label>
          <input id="window" type="number" min={0} max={31} className="input w-20" value={windowDays} onChange={(e) => setWindowDays(Number(e.target.value))} />
          <span>day(s) cancel out.</span>
          <button className="btn" type="submit">
            Save
          </button>
        </form>
      </Card>

      <Card title="Categories">
        <ul className="space-y-1">
          {meta.categories.map((c) => (
            <CategoryRow key={c.id} category={c} onRename={(name) => act(() => api.patchCategory(c.id, { name }))} onDelete={() => act(() => api.deleteCategory(c.id))} />
          ))}
        </ul>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newCat.trim()) return;
            act(() => api.addCategory(newCat.trim(), '#adb5bd')).then(() => setNewCat(''));
          }}
        >
          <input aria-label="New category" className="input flex-1" placeholder="New category" value={newCat} onChange={(e) => setNewCat(e.target.value)} />
          <button className="btn" type="submit">
            Add
          </button>
        </form>
        <p className="mt-3 text-xs text-ink-2">Chart colors go to the seven categories you spend most on; the rest are drawn in gray as “Other”, so every color stays easy to tell apart.</p>
      </Card>

      <Card title="Keyword rules">
        <p className="mb-3 text-sm text-ink-2">
          A destination whose name contains the keyword (as a whole word) gets the category, unless you picked one for it on the Destinations page. Your rules come before the built-in
          ones.
        </p>
        <form
          className="mb-3 flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!rule.pattern.trim() || !rule.categoryId) return;
            act(() => api.addRule(rule.pattern, rule.categoryId!)).then(() => setRule({ pattern: '', categoryId: rule.categoryId }));
          }}
        >
          <input aria-label="Keyword" className="input flex-1" placeholder="Keyword, e.g. starbucks" value={rule.pattern} onChange={(e) => setRule({ ...rule, pattern: e.target.value })} />
          <CategorySelect categories={meta.categories} value={rule.categoryId} autoLabel="Category…" onChange={(id) => setRule({ ...rule, categoryId: id })} />
          <button className="btn" type="submit" disabled={!rule.pattern.trim() || !rule.categoryId}>
            Add rule
          </button>
        </form>
        {userRules.length > 0 && (
          <table className="data mb-3">
            <tbody>
              {userRules.map((r) => (
                <tr key={r.id}>
                  <td>{r.pattern}</td>
                  <td>
                    <span className="flex items-center gap-2">
                      <Swatch category={catById.get(r.categoryId)} />
                      {catById.get(r.categoryId)?.name}
                    </span>
                  </td>
                  <td className="text-right">
                    <button className="btn py-1 text-xs" onClick={() => act(() => api.deleteRule(r.id))}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <details className="text-sm">
          <summary className="cursor-pointer text-ink-2">{builtinRules.length} built-in rules</summary>
          <div className="mt-2 space-y-2">
            {meta.categories.map((c) => {
              const ps = builtinRules.filter((r) => r.categoryId === c.id).map((r) => r.pattern);
              if (!ps.length) return null;
              return (
                <p key={c.id}>
                  <span className="font-medium">{c.name}:</span> <span className="text-ink-2">{ps.join(', ')}</span>
                </p>
              );
            })}
          </div>
        </details>
      </Card>
    </div>
  );
}

function CategoryRow({ category: c, onRename, onDelete }: { category: Category; onRename: (name: string) => void; onDelete: () => void }) {
  const [name, setName] = useState(c.name);
  useEffect(() => setName(c.name), [c.name]);
  return (
    <li className="flex items-center gap-2">
      <Swatch category={c} />
      <input
        aria-label={`Name of ${c.name}`}
        className="input flex-1 py-1"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => name.trim() && name !== c.name && onRename(name.trim())}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      {c.slug !== 'uncategorized' && (
        <button
          className="btn py-1 text-xs"
          onClick={() => confirm(`Delete “${c.name}”? Its destinations and rules go back to automatic.`) && onDelete()}
        >
          Delete
        </button>
      )}
    </li>
  );
}
