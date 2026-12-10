import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { connected, disconnected, endSession, restartSession, session, sessionCount, sweep } from '../src/session';

const rows = (id: string) => (session(id).db.prepare('SELECT COUNT(*) AS n FROM merchants').get() as { n: number }).n;
const addRow = (id: string) => session(id).db.prepare("INSERT INTO merchants(key, display_name) VALUES ('x', 'X')").run();

describe('sessions', () => {
  it('start empty, with the built-in categories, and are separate per tab', () => {
    const a = randomUUID();
    const b = randomUUID();
    addRow(a);
    expect(rows(a)).toBe(1);
    expect(rows(b)).toBe(0);
    expect((session(a).db.prepare('SELECT COUNT(*) AS n FROM categories').get() as { n: number }).n).toBeGreaterThan(10);
    endSession(a);
    endSession(b);
  });

  it('a new import starts over: the previous data is gone and its database closed', () => {
    const a = randomUUID();
    addRow(a);
    const old = session(a).db;
    restartSession(a);
    expect(rows(a)).toBe(0);
    expect(() => old.prepare('SELECT 1').get()).toThrow();
    endSession(a);
  });

  it('end when the tab’s live connection closes, data and all', () => {
    const a = randomUUID();
    connected(a);
    addRow(a);
    const db = session(a).db;
    const before = sessionCount();
    disconnected(a);
    expect(sessionCount()).toBe(before - 1);
    expect(() => db.prepare('SELECT 1').get()).toThrow();
    expect(rows(a)).toBe(0); // the same id later is a new, empty session
    endSession(a);
  });

  it('a session that never connected ends once it has been quiet for a while', () => {
    const a = randomUUID();
    const b = randomUUID();
    session(a);
    connected(b);
    const later = Date.now() + 3 * 60_000;
    expect(sweep(later)).toBeGreaterThanOrEqual(1);
    expect(endSession(a)).toBe(false); // already gone
    expect(endSession(b)).toBe(true); // a connected tab is kept
  });
});
