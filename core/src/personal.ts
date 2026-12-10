import { z } from 'zod';
import type { Db } from './db';
import { getSetting, setSetting, transaction } from './db';
import { normalizeText } from './merchants/normalize';

/**
 * The user's own rules, from a `personal.json` they keep themselves (see personal.example.json) and drop
 * in with their statements or load in Settings. The code stays generic; what is specific to one person
 * lives here. It holds rules only, never statement data, and like everything else it lives only in the
 * tab's memory: it is never uploaded, stored or deployed.
 */
const words = z.array(z.string().trim().min(1).max(120)).max(2000);
export const personalSchema = z
  .object({
    /** Category slug (or category name) → destination names or words that belong to it. */
    categories: z.record(z.string(), words).default({}),
    /** Payers whose money is always income (an employer). */
    incomeSources: words.default([]),
    /** Destinations that are the user's own accounts (at banks they don't import). */
    ownAccounts: words.default([]),
    /** Destinations left out of the analytics. */
    exclude: words.default([]),
    /** Starting value of "Subtract money people sent back". */
    netPersonTransfers: z.boolean().optional(),
    /** Starting value of "Count moves between your own accounts" (on when left out). */
    countOwnTransfers: z.boolean().optional(),
    /** Main currency; otherwise that of the statement with the most rows. */
    mainCurrency: z.string().regex(/^[A-Z]{3}$/).optional(),
  })
  .strict();
export type Personal = z.infer<typeof personalSchema>;

export const EMPTY_PERSONAL: Personal = { categories: {}, incomeSources: [], ownAccounts: [], exclude: [] };

/** Reads a personal.json text; throws an Error whose message says what is wrong. */
export function parsePersonal(text: string): Personal {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`not valid JSON (${(err as Error).message})`);
  }
  const r = personalSchema.safeParse(json);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join('.') || 'file'}: ${i.message}`).join('; '));
  return r.data;
}

/** What the Settings page shows about the rules. */
export function personalSummary(p: Personal | null, fileName: string | null, error: string | null) {
  const q = p ?? EMPTY_PERSONAL;
  return {
    found: !!p,
    fileName,
    error,
    categoryWords: Object.values(q.categories).reduce((n, l) => n + l.length, 0),
    incomeSources: q.incomeSources,
    ownAccounts: q.ownAccounts,
    exclude: q.exclude,
  };
}

/** The rules the session was given (stored in its database, so they go when the session goes). */
export function personalOf(db: Db): Personal {
  const raw = getSetting(db, 'personal');
  return raw ? (JSON.parse(raw) as Personal) : EMPTY_PERSONAL;
}

/**
 * Puts the personal rules into a session: category rules (as the user's), the switches, the main currency,
 * and the flags of destinations that already exist (new ones get them as they are created).
 */
export function applyPersonal(db: Db, p: Personal) {
  transaction(db, () => {
    setSetting(db, 'personal', JSON.stringify(p));
    const cats = db.prepare('SELECT id, slug, name FROM categories').all() as { id: number; slug: string | null; name: string }[];
    const insert = db.prepare("INSERT OR IGNORE INTO category_rules(pattern, category_id, source) VALUES (?, ?, 'user')");
    for (const [key, patterns] of Object.entries(p.categories)) {
      const cat = cats.find((c) => c.slug === key) ?? cats.find((c) => normalizeText(c.name) === normalizeText(key));
      if (!cat) continue;
      for (const pattern of patterns) insert.run(normalizeText(pattern), cat.id);
    }
    if (p.netPersonTransfers !== undefined) setSetting(db, 'net_person_transfers', p.netPersonTransfers ? '1' : '0');
    if (p.countOwnTransfers !== undefined) setSetting(db, 'count_own_transfers', p.countOwnTransfers ? '1' : '0');
    if (p.mainCurrency && !getSetting(db, 'base_currency')) setSetting(db, 'base_currency', p.mainCurrency);
    const own = nameMatcher(p.ownAccounts);
    const excluded = nameMatcher(p.exclude);
    const income = nameMatcher(p.incomeSources);
    for (const m of db.prepare('SELECT id, key FROM merchants').all() as { id: number; key: string }[]) {
      if (own(m.key)) db.prepare('UPDATE merchants SET own_account = 1 WHERE id = ?').run(m.id);
      if (excluded(m.key)) db.prepare('UPDATE merchants SET excluded = 1 WHERE id = ?').run(m.id);
      if (income(m.key)) db.prepare('UPDATE merchants SET income = 1 WHERE id = ? AND income IS NULL').run(m.id);
    }
  });
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whole-word matcher for a list of names, against a destination's key ("person:" left out). */
export function nameMatcher(list: string[]): (merchantKey: string) => boolean {
  const res = list.map((w) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escape(normalizeText(w))}(?:$|[^\\p{L}\\p{N}])`, 'u'));
  return (key) => res.length > 0 && res.some((re) => re.test(key.replace(/^person:/, '')));
}
