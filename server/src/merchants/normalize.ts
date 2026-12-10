import type { TxDetails, TxKind } from '../import/types';

/** Lowercase, no diacritics, single spaces. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const PROCESSOR_PREFIX = /^(payu|mpy|ep|sumup|sq|paypal|zettle|pp|izettle|stripe|google|apple\.com\/bill)\s*\*\s*/;

/** Key for a merchant name: processor prefixes ("PAYU*") and trailing store numbers removed. */
export function merchantKey(name: string): string {
  let k = normalizeText(name).replace(PROCESSOR_PREFIX, '');
  k = k.replace(/(\s+#?\d{2,})+$/, '');
  return k || normalizeText(name);
}

const HONORIFICS = new Set(['dl', 'dna', 'd-na', 'd-l', 'mr', 'mrs', 'ms', 'miss']);

/** The words of a person's name, lowercase, without diacritics or titles, sorted: "Dl POPESCU Andrei" -> "andrei popescu". */
export function nameWords(name: string): string {
  return normalizeText(name)
    .replace(/\bpersoana fizica\b|\bpfa\b/g, ' ')
    .replace(/[.,;]/g, ' ')
    .split(' ')
    .filter((w) => w.length > 1 && !HONORIFICS.has(w)) // single letters are middle initials ("IONESCU M MARIA-ELENA")
    .sort()
    .join(' ');
}

/** Same person whatever the word order, titles or middle initial ("IONESCU M MARIA-ELENA" = "Maria-Elena Ionescu"). */
export function sameName(a: string, b: string): boolean {
  const x = nameWords(a);
  return x !== '' && x === nameWords(b);
}

const PERSON_DESC = /^transfer (?:to|from) (.+)$/i;

export interface Destination {
  key: string;
  displayName: string;
}

/**
 * Who the money went to (or came from). Transfers to and from the same person share a key, so a
 * transfer out and the money sent back land on the same destination. Card payments use Revolut's
 * cleaned-up description ("Petrom"), which is steadier than the raw "To:" line ("Omv 1079, Cluj").
 */
export function destinationOf(description: string, kind: TxKind, details: TxDetails): Destination {
  if (kind === 'transfer_out' || kind === 'transfer_in') {
    const fromDesc = PERSON_DESC.exec(description)?.[1];
    const counterparty = (kind === 'transfer_out' ? details.to : details.from)?.split(',')[0];
    const name = (fromDesc ?? counterparty ?? description).trim();
    return { key: `person:${normalizeText(name)}`, displayName: titleCase(name) };
  }
  if (kind === 'topup') return { key: 'topup', displayName: 'Top-ups' };
  if (kind === 'exchange') {
    const cur = /(?:to|from) ([A-Z]{3})/.exec(description)?.[1];
    return { key: `exchange:${(cur ?? '').toLowerCase()}`, displayName: description };
  }
  // "Payment from ACME SRL" (money received from a bank account): the payer is the destination.
  const payer = /^payment from (.+)$/i.exec(description)?.[1];
  const name = payer || description || details.to?.split(',')[0] || 'Unknown';
  return { key: merchantKey(name), displayName: name };
}

function titleCase(name: string): string {
  if (name !== name.toUpperCase()) return name;
  return name.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
}
