import initSqlJs, { type Database, type SqlJsStatic, type SqlValue, type Statement } from 'sql.js';

/**
 * SQLite compiled to WebAssembly (sql.js): each session is a database in the tab's memory, nothing on disk.
 * This wrapper offers the small part of node:sqlite's API the app uses (prepare → get/all/run, exec, close).
 */
type Param = string | number | null | Uint8Array;
type Row = Record<string, SqlValue>;

export interface Stmt {
  get(...params: Param[]): Row | undefined;
  all(...params: Param[]): Row[];
  run(...params: Param[]): { changes: number; lastInsertRowid: number };
}

export interface Db {
  prepare(sql: string): Stmt;
  exec(sql: string): void;
  close(): void;
}

let SQL: SqlJsStatic | null = null;

/**
 * Loads SQLite once, before the first openDb. In the browser pass where the .wasm file is served
 * (Vite: `import url from 'sql.js/dist/sql-wasm-browser.wasm?url'`); in Node it is found next to sql.js.
 */
export async function initSqlite(wasmUrl?: string): Promise<void> {
  SQL ??= await initSqlJs(wasmUrl ? { locateFile: () => wasmUrl } : undefined);
}

class SqlJsDb implements Db {
  /** Compiled statements live in WebAssembly memory: compile each SQL text once and free them all on close. */
  private statements = new Map<string, Statement>();
  private open = true;

  constructor(private db: Database) {}

  prepare(sql: string): Stmt {
    const stmt = () => {
      if (!this.open) throw new Error('The session has ended.');
      let s = this.statements.get(sql);
      if (!s) this.statements.set(sql, (s = this.db.prepare(sql)));
      return s;
    };
    const step = <T>(params: Param[], read: (s: Statement) => T): T => {
      const s = stmt();
      try {
        s.bind(params);
        return read(s);
      } finally {
        s.reset();
      }
    };
    return {
      get: (...params) => step(params, (s) => (s.step() ? (s.getAsObject() as Row) : undefined)),
      all: (...params) =>
        step(params, (s) => {
          const rows: Row[] = [];
          while (s.step()) rows.push(s.getAsObject() as Row);
          return rows;
        }),
      run: (...params) => {
        step(params, (s) => {
          while (s.step());
        });
        const changes = this.db.getRowsModified();
        const id = this.db.exec('SELECT last_insert_rowid()')[0]?.values[0]?.[0];
        return { changes, lastInsertRowid: Number(id ?? 0) };
      },
    };
  }

  exec(sql: string) {
    if (!this.open) throw new Error('The session has ended.');
    this.db.exec(sql);
  }

  close() {
    if (!this.open) return;
    this.open = false;
    for (const s of this.statements.values()) s.free();
    this.statements.clear();
    this.db.close();
  }
}

/** Each entry upgrades the schema by one version (PRAGMA user_version). Never edit a shipped entry; append. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE imports (
    id              INTEGER PRIMARY KEY,
    filename        TEXT NOT NULL,
    sha256          TEXT NOT NULL,
    bank            TEXT NOT NULL,
    currency        TEXT NOT NULL,
    period_from     TEXT,
    period_to       TEXT,
    opening_minor   INTEGER,
    closing_minor   INTEGER,
    out_total_minor INTEGER,
    in_total_minor  INTEGER,
    reconciled      INTEGER NOT NULL,
    report          TEXT NOT NULL,          -- JSON ImportReport
    imported_at     TEXT NOT NULL,
    UNIQUE (sha256, currency)
  );
  CREATE TABLE categories (
    id    INTEGER PRIMARY KEY,
    slug  TEXT UNIQUE,                    -- set for seeded categories; stable across renames
    name  TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL,
    sort  INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE merchants (
    id           INTEGER PRIMARY KEY,
    key          TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    category_id  INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    excluded     INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE merchant_aliases (
    key         TEXT PRIMARY KEY,
    merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE
  );
  CREATE TABLE transactions (
    id                   INTEGER PRIMARY KEY,
    import_id            INTEGER NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
    fingerprint          TEXT NOT NULL UNIQUE,
    date                 TEXT NOT NULL,
    description          TEXT NOT NULL,
    kind                 TEXT NOT NULL,
    amount_minor         INTEGER NOT NULL,
    currency             TEXT NOT NULL,
    fee_minor            INTEGER NOT NULL DEFAULT 0,
    balance_after_minor  INTEGER,
    details              TEXT NOT NULL,      -- JSON TxDetails
    flag                 TEXT,
    merchant_id          INTEGER NOT NULL REFERENCES merchants(id),
    base_amount_minor    INTEGER,            -- NULL until an exchange rate is known
    category_override_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    excluded_override    INTEGER             -- NULL: follow the destination; 0/1: forced
  );                                         -- share_percent added in migration 2
  CREATE INDEX transactions_date ON transactions(date);
  CREATE INDEX transactions_merchant ON transactions(merchant_id);
  CREATE TABLE category_rules (
    id          INTEGER PRIMARY KEY,
    pattern     TEXT NOT NULL,
    category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    source      TEXT NOT NULL,               -- builtin | user
    UNIQUE (pattern, source)
  );
  CREATE TABLE offset_groups (
    id         INTEGER PRIMARY KEY,
    source     TEXT NOT NULL,                -- auto | manual
    status     TEXT NOT NULL,                -- active | dismissed
    created_at TEXT NOT NULL
  );
  CREATE TABLE offset_members (
    group_id       INTEGER NOT NULL REFERENCES offset_groups(id) ON DELETE CASCADE,
    transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, transaction_id)
  );
  CREATE TABLE fx_rates (
    date          TEXT NOT NULL,
    currency      TEXT NOT NULL,
    rate_per_eur  REAL NOT NULL,
    PRIMARY KEY (date, currency)
  );
  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 2: split payments (the user's share of e.g. a hotel paid 50/50).
  `
  ALTER TABLE transactions ADD COLUMN share_percent INTEGER CHECK (share_percent BETWEEN 1 AND 100);
  `,
  // 3: moves between the user's own accounts, and choosing what is income.
  `
  ALTER TABLE imports ADD COLUMN owner TEXT;                        -- account holder as printed
  ALTER TABLE merchants ADD COLUMN own_account INTEGER NOT NULL DEFAULT 0;  -- 1: the user's own account, never spending
  ALTER TABLE merchants ADD COLUMN income INTEGER;                  -- NULL: by keywords; 1: money in from it is income; 0: never
  ALTER TABLE transactions ADD COLUMN income_override INTEGER;      -- NULL: follow the destination/keywords; 0/1: forced
  ALTER TABLE transactions ADD COLUMN own_pair_id INTEGER;          -- the other side of a move between own accounts
  ALTER TABLE transactions ADD COLUMN own_pair_dismissed INTEGER NOT NULL DEFAULT 0;  -- the user said it is not one
  `,
];

/** Opens a new, empty session database in memory (call initSqlite first). */
export function openDb(): Db {
  if (!SQL) throw new Error('SQLite is not loaded yet (initSqlite).');
  const db = new SqlJsDb(new SQL.Database());
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

function migrate(db: Db) {
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getSetting(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSetting(db: Db, key: string, value: string) {
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}
