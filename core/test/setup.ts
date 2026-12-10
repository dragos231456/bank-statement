import { initSqlite } from '../src/db';

// The same SQLite (WebAssembly) the browser uses.
await initSqlite();
