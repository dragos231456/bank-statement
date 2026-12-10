/** Wording printed on Revolut statements. Only English has been checked against a real statement. */
export interface Labels {
  statementTitle: RegExp;
  balanceSummary: RegExp;
  /** "Account transactions from January 1, 2026 to December 9, 2026"; group 1 is the section name. */
  sectionTitle: RegExp;
  importedSection: RegExp;
  date: RegExp;
  description: RegExp;
  moneyOut: RegExp;
  moneyIn: RegExp;
  balance: RegExp;
  total: RegExp;
  footer: RegExp;
  months: string[];
}

export const EN: Labels = {
  statementTitle: /^([A-Z]{3}) Statement$/,
  balanceSummary: /^Balance summary$/,
  sectionTitle: /^(.+?) from (\w+ \d{1,2}, \d{4}) to (\w+ \d{1,2}, \d{4})$/,
  importedSection: /^Account transactions$/,
  date: /^(Date|Start date)$/,
  description: /^Description$/,
  moneyOut: /^Money out$/,
  moneyIn: /^Money in$/,
  balance: /^Balance$/,
  total: /^Total$/,
  footer: /^(Report lost or stolen card|© \d{4} Revolut)/,
  months: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'],
};

export const LANGUAGES = [EN];

/** "Jan 3, 2026" or "January 3, 2026" -> "2026-01-03". */
export function parseDate(text: string, labels: Labels): string | null {
  const m = /^(\p{L}+)\.? (\d{1,2}),? (\d{4})$/u.exec(text.trim());
  if (!m) return null;
  const month = labels.months.indexOf(m[1].slice(0, 3).toLowerCase());
  if (month < 0) return null;
  return `${m[3]}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}
