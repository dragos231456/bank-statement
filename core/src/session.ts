import { seedCategories } from './categorize/categorize';
import { type Db, openDb } from './db';
import { applyPersonal, parsePersonal, type Personal, personalSummary } from './personal';

/**
 * A browser tab is a session: its data is a SQLite database in the tab's memory. Closing or reloading the
 * tab ends it, data and all; nothing is stored on disk or sent anywhere. Importing starts the session
 * over: the previous data, settings and corrections are dropped first.
 *
 * The personal rules (personal.json) the user gave this tab are kept across imports, in the same memory.
 */
export class Session {
  db: Db;
  private personal: Personal | null = null;
  private personalName: string | null = null;
  private personalError: string | null = null;

  constructor(readonly fetchFn: typeof fetch = (input, init) => fetch(input, init)) {
    this.db = this.freshDb();
  }

  private freshDb(): Db {
    const db = openDb();
    seedCategories(db);
    if (this.personal) applyPersonal(db, this.personal);
    return db;
  }

  /** Drops everything and starts empty (a new import). */
  restart(): Db {
    this.db.close();
    return (this.db = this.freshDb());
  }

  /** Reads a personal.json and applies it to this session (and the ones after it, in this tab). Throws if it is not valid. */
  setPersonal(fileName: string, text: string) {
    try {
      this.personal = parsePersonal(text);
    } catch (err) {
      this.personalError = `${fileName} was not used: ${(err as Error).message}`;
      throw new Error(this.personalError);
    }
    this.personalName = fileName;
    this.personalError = null;
    applyPersonal(this.db, this.personal);
  }

  /** Forgets the personal rules; the next import starts without them. */
  clearPersonal() {
    this.personal = null;
    this.personalName = null;
    this.personalError = null;
  }

  personalSummary() {
    return personalSummary(this.personal, this.personalName, this.personalError);
  }

  end() {
    this.db.close();
  }
}
