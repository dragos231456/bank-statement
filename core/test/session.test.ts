import { describe, expect, it } from 'vitest';
import { createApi } from '../src/api';
import { Session } from '../src/session';

const noNetwork = (() => {
  throw new Error('no network in tests');
}) as unknown as typeof fetch;

const count = (s: Session, table: string) => (s.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const csv = (text: string) => new TextEncoder().encode(text);
const STATEMENT = csv('Date,Description,Amount,Currency\n2026-03-02,Corner Shop,-12.50,EUR\n2026-03-03,Corner Shop,-7.50,EUR\n');

describe('sessions', () => {
  it('start empty, with the built-in categories, and are separate per tab', () => {
    const a = new Session(noNetwork);
    const b = new Session(noNetwork);
    a.db.prepare("INSERT INTO merchants(key, display_name) VALUES ('x', 'X')").run();
    expect(count(a, 'merchants')).toBe(1);
    expect(count(b, 'merchants')).toBe(0);
    expect(count(a, 'categories')).toBeGreaterThan(10);
    a.end();
    b.end();
  });

  it('a new import starts over: the previous data, settings and corrections are gone and the old database closed', async () => {
    const s = new Session(noNetwork);
    const api = createApi(s);
    await api.importFiles([{ name: 'a.csv', bytes: STATEMENT }]);
    expect(api.meta()).toMatchObject({ transactions: 2 });
    await api.saveSettings({ netPersonTransfers: true });
    const old = s.db;
    await api.importFiles([{ name: 'b.csv', bytes: csv('Date,Description,Amount,Currency\n2026-04-01,Other Shop,-3.00,EUR\n') }]);
    expect(api.meta()).toMatchObject({ transactions: 1, netPersonTransfers: false });
    expect(() => old.prepare('SELECT 1').get()).toThrow();
    s.end();
  });

  it('keeps the personal rules given with the statements for the imports after', async () => {
    const s = new Session(noNetwork);
    const api = createApi(s);
    const personal = csv(JSON.stringify({ exclude: ['corner shop'] }));
    const { reports } = await api.importFiles([
      { name: 'personal.json', bytes: personal },
      { name: 'a.csv', bytes: STATEMENT },
    ]);
    expect(reports.map((r) => r.error)).toEqual([null, null]);
    expect(api.analytics({}).totalMinor).toBe(0); // the only destination is excluded
    await api.importFiles([{ name: 'a.csv', bytes: STATEMENT }]);
    expect(api.analytics({}).totalMinor).toBe(0);
    expect(api.meta().personal).toMatchObject({ found: true, fileName: 'personal.json', exclude: ['corner shop'] });
    s.end();
  });

  it('reports a broken personal.json and still imports the statements', async () => {
    const s = new Session(noNetwork);
    const api = createApi(s);
    const { reports } = await api.importFiles([
      { name: 'personal.json', bytes: csv('{"incomeSource": ["typo"]}') },
      { name: 'a.csv', bytes: STATEMENT },
    ]);
    expect(reports[0].error).toMatch(/personal\.json was not used/);
    expect(api.meta()).toMatchObject({ transactions: 2, personal: { found: false } });
    s.end();
  });

  it('a closed session refuses to be used', () => {
    const s = new Session(noNetwork);
    s.end();
    expect(() => s.db.prepare('SELECT 1').get()).toThrow(/ended/);
  });
});
