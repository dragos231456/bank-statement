import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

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

/** Opens a database: ':memory:' for a session (nothing on disk), a file path only in tests. */
export function openDb(file: string): Db {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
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
