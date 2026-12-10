import { describe, expect, it } from 'vitest';
import { BUILTIN_RULES, DEFAULT_CATEGORIES } from '../src/categorize/builtinRules';
import { buildCategoryContext, ruleCategory, type Rule } from '../src/categorize/categorize';
import { destinationOf, merchantKey } from '../src/merchants/normalize';

const categories = DEFAULT_CATEGORIES.map((c, i) => ({ id: i + 1, slug: c.slug as string }));
const idOf = (slug: string) => categories.find((c) => c.slug === slug)!.id;
const builtin: Rule[] = Object.entries(BUILTIN_RULES).flatMap(([slug, ps]) => ps.map((p) => ({ pattern: p, categoryId: idOf(slug), source: 'builtin' as const })));
const ctx = (extra: Rule[] = []) => buildCategoryContext(categories, [...builtin, ...extra]);
const cat = (name: string, kind: Parameters<typeof ruleCategory>[2] = 'card_payment', extra: Rule[] = []) => {
  const key = destinationOf(name, kind, {}).key;
  return categories.find((c) => c.id === ruleCategory(ctx(extra), key, kind))!.slug;
};

describe('categorizer', () => {
  it.each([
    ['Lidl', 'groceries'],
    ['Bolt Food', 'delivery'],
    ['Bolt', 'transport'],
    ['Metro de Madrid', 'transport'],
    ['Metro', 'groceries'],
    ['Petrom', 'fuel'],
    ['Pizzeria Țărănească', 'restaurants'],
    ['Wizz Air Malta Limited*Luqa', 'travel'],
    ['Dr.Max', 'health'],
    ['Something Unknown', 'uncategorized'],
  ])('%s -> %s', (name, slug) => expect(cat(name)).toBe(slug));

  it('matches whole words only', () => {
    expect(cat('Molnar Bakeshop')).not.toBe('fuel');
    expect(cat('Digital Ocean')).toBe('uncategorized');
  });

  it('puts transfers, ATM and fees in their fixed category, and never applies shop keywords to people', () => {
    expect(cat('Transfer to ANDREI SHELL', 'transfer_out')).toBe('people');
    expect(cat('Cash withdrawal', 'atm')).toBe('cash');
    expect(cat('Metal plan fee', 'fee')).toBe('fees');
  });

  it('applies user rules before everything else', () => {
    const rent: Rule = { pattern: 'andrei shell', categoryId: idOf('bills'), source: 'user' };
    expect(cat('Transfer to ANDREI SHELL', 'transfer_out', [rent])).toBe('bills');
    const lidl: Rule = { pattern: 'lidl', categoryId: idOf('shopping'), source: 'user' };
    expect(cat('Lidl', 'card_payment', [lidl])).toBe('shopping');
  });
});

describe('destinations', () => {
  it('gives a transfer out and the money back the same destination', () => {
    const out = destinationOf('Transfer to JOHN DOE', 'transfer_out', {});
    const back = destinationOf('Transfer from JOHN DOE', 'transfer_in', {});
    expect(out).toEqual({ key: 'person:john doe', displayName: 'John Doe' });
    expect(back.key).toBe(out.key);
  });

  it('strips payment processor prefixes and store numbers', () => {
    expect(merchantKey('PAYU*eMAG.ro')).toBe('emag.ro');
    expect(merchantKey('Kaufland 1400')).toBe('kaufland');
    expect(merchantKey('Pizzeria Țărănească')).toBe('pizzeria taraneasca');
  });
});
