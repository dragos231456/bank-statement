import type { TextLine } from './pdfText';

export type TxKind =
  | 'card_payment'
  | 'transfer_out'
  | 'transfer_in'
  | 'topup'
  | 'exchange'
  | 'internal'
  | 'atm'
  | 'fee'
  | 'refund'
  | 'other';

export const TX_KINDS: readonly TxKind[] = ['card_payment', 'transfer_out', 'transfer_in', 'topup', 'exchange', 'internal', 'atm', 'fee', 'refund', 'other'];

export interface TxDetails {
  to?: string;
  from?: string;
  reference?: string;
  /** Last four digits only. */
  cardLast4?: string;
  /** Amount in the merchant's currency for foreign card payments, or the amount received by an exchange. */
  original?: { minor: number; currency: string };
  rate?: string;
}

export interface ParsedTransaction {
  date: string;
  description: string;
  kind: TxKind;
  /** Signed, in the statement currency: negative is money out. Includes any fee. */
  amountMinor: number;
  feeMinor: number;
  balanceAfterMinor: number | null;
  /** Revolut's own id, when printed. */
  externalId: string | null;
  details: TxDetails;
  /** Set when the running balance doesn't match this row. */
  flag: string | null;
  /** For rows with no id and no balance: which of several identical rows in the file this is (0 = first). */
  occurrence?: number;
}

export interface ParsedStatement {
  bank: string;
  currency: string;
  /** Account holder as printed; transfers to or from this name are moves between own accounts. */
  owner?: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  summary: { openingMinor: number; outMinor: number; inMinor: number; closingMinor: number } | null;
  transactions: ParsedTransaction[];
  /** Rows of sections we don't import (pending, reverted, ...), by section title. */
  skipped: { section: string; rows: number }[];
  reconciliation: Reconciliation;
}

export interface Reconciliation {
  ok: boolean;
  /** Rows whose balance doesn't follow from the previous one. */
  badRows: number;
  totals: { outMinor: number; inMinor: number } | null;
  messages: string[];
}

export interface StatementParser {
  id: string;
  detect(lines: TextLine[]): boolean;
  parse(lines: TextLine[]): ParsedStatement[];
}
