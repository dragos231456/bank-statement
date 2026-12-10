import type { Db } from '../db';
import { getSetting, setSetting } from '../db';
import type { TxKind } from '../import/types';
import { normalizeText } from '../merchants/normalize';

/** Money in of these kinds can be income. Refunds, exchanges, top-ups (the user's own money) and moves between own accounts never are. */
const INCOME_KINDS = new Set<TxKind>(['transfer_in', 'other']);

/**
 * Words banks and employers put on a salary payment, in the languages of the supported banks and a few
 * more. A payer whose transfer says "salary" is income until the user says otherwise.
 */
export const DEFAULT_INCOME_KEYWORDS = ['salary', 'salariu', 'salar', 'payroll', 'wage', 'wages', 'lohn', 'gehalt', 'salaire', 'stipendio', 'sueldo', 'pensie', 'pension'];

/** Words that mark income, matched as whole words in the payer, description and reference. Set in Settings. */
export function incomeKeywords(db: Db): string[] {
  const raw = getSetting(db, 'income_keywords');
  if (raw === null) return DEFAULT_INCOME_KEYWORDS;
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : DEFAULT_INCOME_KEYWORDS;
  } catch {
    return DEFAULT_INCOME_KEYWORDS;
  }
}

export function setIncomeKeywords(db: Db, keywords: string[]) {
  const clean = [...new Set(keywords.map((k) => normalizeText(k)).filter((k) => k.length >= 2))];
  setSetting(db, 'income_keywords', JSON.stringify(clean));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface IncomeCandidate {
  id: number;
  kind: TxKind;
  amountMinor: number;
  description: string;
  details: string;
  merchantId: number;
  merchantKey: string;
  /** The transaction's own choice: 1 income, 0 not, null follow the payer. */
  incomeOverride: 0 | 1 | null;
}

/**
 * Ids of money-in transactions that are income. The user decides, most specific first: the
 * transaction's own choice, else the payer's ("income source" or "never income"), else the keywords.
 * `kinds` gives the kind to judge by (a move between own accounts counts as `internal`).
 */
export function findIncome(txs: IncomeCandidate[], keywords: string[], payerIncome: Map<number, boolean> = new Map()): Set<number> {
  const res = keywords.map((k) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escape(normalizeText(k))}(?:$|[^\\p{L}\\p{N}])`, 'u'));
  const ids = new Set<number>();
  for (const t of txs) {
    if (t.amountMinor <= 0 || !INCOME_KINDS.has(t.kind)) continue;
    let income: boolean;
    if (t.incomeOverride !== null) income = t.incomeOverride === 1;
    else if (payerIncome.has(t.merchantId)) income = payerIncome.get(t.merchantId)!;
    else {
      const haystack = normalizeText(`${t.merchantKey.replace(/^person:/, '')} ${t.description} ${t.details}`);
      income = res.some((re) => re.test(haystack));
    }
    if (income) ids.add(t.id);
  }
  return ids;
}

/** Money in that could be income: the kinds above, received (not a move between own accounts). */
export function canBeIncome(kind: TxKind, amountMinor: number): boolean {
  return amountMinor > 0 && INCOME_KINDS.has(kind);
}
