import { describe, expect, it } from 'vitest';
import { inferKind } from '../src/import/revolutPdf';

// The parser is checked against a real statement by test/private/revolutPdf.private.test.ts (git-ignored with its fixture).

describe('inferKind', () => {
  it.each([
    ['Apple Pay top-up by *1234', 100, false, 'topup'],
    ['Payment from ACME BANK', 100, false, 'topup'],
    ['Exchanged to EUR', -100, false, 'exchange'],
    ['Transfer to JOHN DOE', -100, false, 'transfer_out'],
    ['Transfer from JOHN DOE', 100, false, 'transfer_in'],
    ['To Savings pocket', -100, false, 'internal'],
    ['Cash withdrawal at Bank', -100, true, 'atm'],
    ['Metal plan fee', -100, false, 'fee'],
    ['Lidl', -100, true, 'card_payment'],
    ['Lidl', 100, true, 'refund'],
    ['Wizz Air', -100, false, 'other'],
  ] as const)('%s', (d, amount, card, kind) => expect(inferKind(d, amount, card)).toBe(kind));
});
