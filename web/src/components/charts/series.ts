import { categoryColor } from '../../format';
import type { Analytics, Category } from '../../types';

export const OTHER = -1;

export interface Series {
  /** Category id, or OTHER for the folded tail. */
  id: number;
  name: string;
  color: string;
}

/**
 * The series a chart draws: categories with a color slot (the all-time top 7), then Uncategorized,
 * then "Other" for the rest. At most 9, never a generated color, and a category keeps its color in every period.
 */
export function seriesFor(categories: Category[], present: Set<number>): Series[] {
  const slotted = categories.filter((c) => c.slot && present.has(c.id)).sort((a, b) => a.slot! - b.slot!);
  const uncat = categories.find((c) => c.slug === 'uncategorized' && present.has(c.id));
  const hasOther = [...present].some((id) => !slotted.some((c) => c.id === id) && id !== uncat?.id);
  return [
    ...slotted.map((c) => ({ id: c.id, name: c.name, color: categoryColor(c) })),
    ...(uncat ? [{ id: uncat.id, name: uncat.name, color: categoryColor(uncat) }] : []),
    ...(hasOther ? [{ id: OTHER, name: 'Other', color: 'var(--series-other)' }] : []),
  ];
}

/** Maps a category id to the series it's drawn in. */
export function seriesIdOf(series: Series[], categoryId: number): number {
  return series.some((s) => s.id === categoryId) ? categoryId : OTHER;
}

export function categoryTotals(a: Analytics, series: Series[]) {
  const totals = new Map<number, { total: number; count: number; members: string[] }>();
  for (const c of a.byCategory) {
    const id = seriesIdOf(series, c.categoryId);
    const t = totals.get(id) ?? { total: 0, count: 0, members: [] };
    t.total += c.totalMinor;
    t.count += c.count;
    t.members.push(c.name);
    totals.set(id, t);
  }
  return totals;
}
