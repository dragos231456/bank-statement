import { seedCategories } from './categorize/categorize';
import { type Db, openDb } from './db';
import { applyPersonal, personal } from './personal';

/**
 * Sessions keep nothing on disk. A browser tab is a session: it opens a live connection
 * (`/api/session/:id/live`), and when that connection closes (tab closed or reloaded) the session's
 * in-memory database is closed and gone. Importing starts a new session in the same tab: the
 * previous data is dropped first.
 */
export interface Session {
  id: string;
  db: Db;
  /** Open live connections of the tab (0 or 1, briefly 2 while reconnecting). */
  live: number;
  lastSeen: number;
}

export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A session that never connected, or lost its connection without closing it, ends after this long. */
const IDLE_MS = 2 * 60_000;
/** Each session is a full database in memory; old ones give way past this many. */
const MAX_SESSIONS = 20;

const sessions = new Map<string, Session>();

function freshDb(): Db {
  const db = openDb(':memory:');
  seedCategories(db);
  applyPersonal(db, personal().personal);
  return db;
}

/** The tab's session, started on its first request. */
export function session(id: string): Session {
  let s = sessions.get(id);
  if (!s) {
    if (sessions.size >= MAX_SESSIONS) {
      const oldest = [...sessions.values()].sort((a, b) => a.lastSeen - b.lastSeen)[0];
      endSession(oldest.id);
    }
    s = { id, db: freshDb(), live: 0, lastSeen: Date.now() };
    sessions.set(id, s);
  }
  s.lastSeen = Date.now();
  return s;
}

/** Drops everything of the session and starts it again empty (a new import). */
export function restartSession(id: string): Session {
  const s = session(id);
  s.db.close();
  s.db = freshDb();
  return s;
}

export function endSession(id: string): boolean {
  const s = sessions.get(id);
  if (!s) return false;
  sessions.delete(id);
  s.db.close();
  return true;
}

export function connected(id: string): Session {
  const s = session(id);
  s.live++;
  return s;
}

/** The tab's live connection closed: the tab is gone (closed or reloaded), and so is its session. */
export function disconnected(id: string): void {
  const s = sessions.get(id);
  if (!s) return;
  s.live = Math.max(0, s.live - 1);
  if (s.live === 0) endSession(id);
}

/** Ends sessions with no live connection that have been quiet for a while. */
export function sweep(now = Date.now()): number {
  let n = 0;
  for (const s of [...sessions.values()]) if (s.live === 0 && now - s.lastSeen > IDLE_MS && endSession(s.id)) n++;
  return n;
}

export function sessionCount(): number {
  return sessions.size;
}

setInterval(sweep, 30_000).unref();
