import { normalizeText } from '../merchants/normalize';

/** Text of a CSV file: UTF-8 (with or without BOM), UTF-16 with BOM, else Windows-1250 (Romanian Excel exports). */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1250').decode(bytes);
  }
}

/** The delimiter that splits the first lines most consistently: comma, semicolon or tab. */
function detectDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 20);
  let best = ',';
  let bestScore = -1;
  for (const d of [',', ';', '\t']) {
    const counts = lines.map((l) => splitLine(l, d).length);
    const max = Math.max(...counts);
    if (max < 2) continue;
    const score = counts.filter((c) => c === max).length * max;
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

function splitLine(line: string, d: string): string[] {
  return parseCsv(line, d)[0] ?? [];
}

/** RFC 4180 rows: quoted fields may hold the delimiter, newlines and doubled quotes. Empty lines are dropped. */
export function parseCsv(text: string, delimiter = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field.trim() === '') {
      quoted = true;
      field = '';
    } else if (c === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  row.push(field.trim());
  if (row.some((f) => f !== '')) rows.push(row);
  return rows;
}

/** A header cell made comparable: lowercase, no diacritics, punctuation as spaces. */
export function headerKey(cell: string): string {
  return normalizeText(cell).replace(/[^a-z0-9()]+/g, ' ').trim();
}

/**
 * A parser for the amounts of one file. The decimal mark is decided once for the whole file
 * ("1.234,56" in Romanian exports, "1,234.56" or "-12.5" in English ones).
 */
export function amountParser(samples: string[]): (cell: string) => number | null {
  let comma = 0;
  let dot = 0;
  for (const s of samples) {
    const t = s.replace(/[^\d.,]/g, '');
    if (/,\d{1,2}$/.test(t) || /\.\d{3},/.test(t)) comma++;
    else if (/\.\d{1,2}$/.test(t) || /,\d{3}\./.test(t) || /\.\d{4,}$/.test(t)) dot++;
  }
  const decimal = comma > dot ? ',' : '.';
  const group = decimal === ',' ? /[.\s  ']/g : /[,\s  ']/g;
  return (cell) => {
    let s = cell.trim().replace(/−/g, '-');
    if (!s) return null;
    let negative = false;
    if (/^\(.*\)$/.test(s)) {
      negative = true;
      s = s.slice(1, -1);
    }
    if (/-\s*$/.test(s)) {
      negative = true;
      s = s.replace(/-\s*$/, '');
    }
    s = s.replace(/[A-Za-z€£$¥]+/g, '').trim();
    if (s.startsWith('-')) {
      negative = !negative;
      s = s.slice(1);
    } else if (s.startsWith('+')) s = s.slice(1);
    s = s.replace(group, '');
    if (decimal === ',') s = s.replace(',', '.');
    if (!/^\d+(\.\d+)?$|^\.\d+$/.test(s)) return null;
    const minor = Math.round(Number(s) * 100);
    return negative ? -minor : minor;
  };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTHS_RO = ['ian', 'feb', 'mar', 'apr', 'mai', 'iun', 'iul', 'aug', 'sep', 'oct', 'noi', 'dec'];

function monthIndex(name: string): number {
  const n = normalizeText(name).slice(0, 3);
  const i = MONTHS.indexOf(n);
  return i >= 0 ? i : MONTHS_RO.indexOf(n);
}

const pad = (n: number | string) => String(n).padStart(2, '0');

/**
 * A parser for the dates of one file, as YYYY-MM-DD. Day-first or month-first ("05/01/2026") is decided
 * once for the whole file: a part above 12 settles it; day-first otherwise (European banks).
 */
export function dateParser(samples: string[]): (cell: string) => string | null {
  let dayFirst = 0;
  let monthFirst = 0;
  for (const s of samples) {
    const m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/.exec(s.trim());
    if (!m) continue;
    if (Number(m[1]) > 12) dayFirst++;
    if (Number(m[2]) > 12) monthFirst++;
  }
  const mdy = monthFirst > dayFirst;
  return (cell) => {
    const s = cell.trim();
    let m = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})/.exec(s);
    if (m) return valid(m[1], m[2], m[3]);
    m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/.exec(s);
    if (m) return mdy ? valid(m[3], m[1], m[2]) : valid(m[3], m[2], m[1]);
    m = /^(\d{1,2})[ .-]?(\p{L}{3,})\.?[ .-]?(\d{4})/u.exec(s); // 5 Jan 2026, 05-ian-2026
    if (m && monthIndex(m[2]) >= 0) return valid(m[3], monthIndex(m[2]) + 1, m[1]);
    m = /^(\p{L}{3,})\.? (\d{1,2}),? (\d{4})/u.exec(s); // Jan 5, 2026
    if (m && monthIndex(m[1]) >= 0) return valid(m[3], monthIndex(m[1]) + 1, m[2]);
    return null;
  };
}

function valid(y: string | number, mo: string | number, d: string | number): string | null {
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${y}-${pad(month)}-${pad(day)}`;
}

/** Index of the first header matching a name in the list (in list order), exactly or as "name (RON)" / "name RON". */
export function findColumn(headers: string[], names: string[]): number {
  for (const n of names) {
    const i = headers.indexOf(n);
    if (i >= 0) return i;
  }
  for (const n of names) {
    const i = headers.findIndex((h) => h.startsWith(`${n} (`) || new RegExp(`^${n} [a-z]{3}$`).test(h));
    if (i >= 0) return i;
  }
  return -1;
}
