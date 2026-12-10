import type { Db } from '../db';
import { transaction } from '../db';
import type { TxKind } from '../import/types';
import { normalizeText } from '../merchants/normalize';
import { BUILTIN_RULES, type CategorySlug, DEFAULT_CATEGORIES } from './builtinRules';

/** Creates the default categories once and re-syncs the built-in rules (so code updates reach existing databases). */
export function seedCategories(db: Db) {
  transaction(db, () => {
    const insertCat = db.prepare('INSERT OR IGNORE INTO categories(slug, name, color, sort) VALUES (?, ?, ?, ?)');
    DEFAULT_CATEGORIES.forEach((c, i) => insertCat.run(c.slug, c.name, c.color, i));
    db.prepare("DELETE FROM category_rules WHERE source = 'builtin'").run();
    const insertRule = db.prepare("INSERT OR IGNORE INTO category_rules(pattern, category_id, source) SELECT ?, id, 'builtin' FROM categories WHERE slug = ?");
    for (const [slug, patterns] of Object.entries(BUILTIN_RULES)) for (const p of patterns) insertRule.run(normalizeText(p), slug);
  });
}

export interface Rule {
  pattern: string;
  categoryId: number;
  source: 'builtin' | 'user';
}

/** Kinds whose category doesn't depend on who received the money. */
const KIND_CATEGORY: Partial<Record<TxKind, CategorySlug>> = {
  atm: 'cash',
  fee: 'fees',
  transfer_out: 'people',
  transfer_in: 'people',
};

export interface CategoryContext {
  slugToId: Map<string, number>;
  /** User rules first, then built-in; longer patterns first within each. */
  rules: { re: RegExp; categoryId: number; source: Rule['source'] }[];
  uncategorizedId: number;
}

export function buildCategoryContext(categories: { id: number; slug: string | null }[], rules: Rule[]): CategoryContext {
  const slugToId = new Map(categories.filter((c) => c.slug).map((c) => [c.slug!, c.id]));
  const sorted = [...rules].sort((a, b) => (a.source === b.source ? b.pattern.length - a.pattern.length : a.source === 'user' ? -1 : 1));
  return {
    slugToId,
    rules: sorted.map((r) => ({ re: wordRegex(r.pattern), categoryId: r.categoryId, source: r.source })),
    uncategorizedId: slugToId.get('uncategorized') ?? categories[0]?.id ?? 0,
  };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRegex = (pattern: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escape(normalizeText(pattern))}(?:$|[^\\p{L}\\p{N}])`, 'u');

/**
 * The category a destination's transactions get when nobody set one by hand: a user rule, then the
 * kind's fixed category (cash, fees, people), then a built-in rule, then Uncategorized.
 * Built-in rules don't apply to transfers, so a person's name can't match a shop's keyword.
 */
export function ruleCategory(ctx: CategoryContext, merchantKey: string, kind: TxKind): number {
  const haystack = merchantKey.replace(/^person:/, '');
  const user = ctx.rules.find((r) => r.source === 'user' && r.re.test(haystack));
  if (user) return user.categoryId;
  const fixed = KIND_CATEGORY[kind];
  if (fixed) return ctx.slugToId.get(fixed) ?? ctx.uncategorizedId;
  const builtin = ctx.rules.find((r) => r.source === 'builtin' && r.re.test(haystack));
  return builtin?.categoryId ?? ctx.uncategorizedId;
}

export function loadCategoryContext(db: Db): CategoryContext {
  const categories = db.prepare('SELECT id, slug FROM categories').all() as { id: number; slug: string | null }[];
  const rules = (db.prepare('SELECT pattern, category_id AS categoryId, source FROM category_rules').all() as unknown as Rule[]);
  return buildCategoryContext(categories, rules);
}
