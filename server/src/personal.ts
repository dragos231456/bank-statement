import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ROOT } from './config';
import type { Db } from './db';
import { setSetting, transaction } from './db';
import { normalizeText } from './merchants/normalize';

/**
 * The user's own rules, kept in `personal.json` next to the app (git-ignored, written by the user, never
 * by the app). The code stays generic; what is specific to one person lives here and applies to every
 * session. It holds rules only, never statement data.
 */
export const PERSONAL_FILE = process.env.SPEND_PERSONAL_FILE ?? path.join(ROOT, 'personal.json');
/** Tests never read the user's file unless pointed at one. */
const IGNORED = !!process.env.VITEST && !process.env.SPEND_PERSONAL_FILE;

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
    /** Main currency; otherwise that of the first statement imported. */
    mainCurrency: z.string().regex(/^[A-Z]{3}$/).optional(),
  })
  .strict();
export type Personal = z.infer<typeof personalSchema>;

const EMPTY: Personal = { categories: {}, incomeSources: [], ownAccounts: [], exclude: [] };
let cached: { personal: Personal; error: string | null; mtime: number } | null = null;

/** Reads `personal.json`, again whenever it changes (the next session picks edits up). A missing file is fine; a broken one is reported and ignored. */
export function personal(): { personal: Personal; error: string | null; mtime: number } {
  const mtime = !IGNORED && fs.existsSync(PERSONAL_FILE) ? fs.statSync(PERSONAL_FILE).mtimeMs : 0;
  if (cached && cached.mtime === mtime) return cached;
  if (!mtime) return (cached = { personal: EMPTY, error: null, mtime });
  try {
    cached = { personal: personalSchema.parse(JSON.parse(fs.readFileSync(PERSONAL_FILE, 'utf8'))), error: null, mtime };
  } catch (err) {
    const message = err instanceof z.ZodError ? err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : (err as Error).message;
    cached = { personal: EMPTY, error: `personal.json was ignored: ${message}`, mtime };
    console.warn(cached.error);
  }
  return cached;
}

/** What the Settings page shows about the file. */
export function personalSummary() {
  const { personal: p, error } = personal();
  return {
    found: !IGNORED && fs.existsSync(PERSONAL_FILE),
    error,
    categoryWords: Object.values(p.categories).reduce((n, l) => n + l.length, 0),
    incomeSources: p.incomeSources,
    ownAccounts: p.ownAccounts,
    exclude: p.exclude,
  };
}

/** Puts the personal rules into a new session: category rules (as the user's), the switch, the main currency. */
export function applyPersonal(db: Db, p: Personal) {
  transaction(db, () => {
    const cats = db.prepare('SELECT id, slug, name FROM categories').all() as { id: number; slug: string | null; name: string }[];
    const insert = db.prepare("INSERT OR IGNORE INTO category_rules(pattern, category_id, source) VALUES (?, ?, 'user')");
    for (const [key, patterns] of Object.entries(p.categories)) {
      const cat = cats.find((c) => c.slug === key) ?? cats.find((c) => normalizeText(c.name) === normalizeText(key));
      if (!cat) {
        console.warn(`personal.json: no category "${key}"`);
        continue;
      }
      for (const pattern of patterns) insert.run(normalizeText(pattern), cat.id);
    }
    if (p.netPersonTransfers !== undefined) setSetting(db, 'net_person_transfers', p.netPersonTransfers ? '1' : '0');
    if (p.mainCurrency) setSetting(db, 'base_currency', p.mainCurrency);
  });
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whole-word matcher for a list of names, against a destination's key ("person:" left out). */
export function nameMatcher(list: string[]): (merchantKey: string) => boolean {
  const res = list.map((w) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escape(normalizeText(w))}(?:$|[^\\p{L}\\p{N}])`, 'u'));
  return (key) => res.length > 0 && res.some((re) => re.test(key.replace(/^person:/, '')));
}
