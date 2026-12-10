import { describe, expect, it } from 'vitest';
import { parseMoney } from '../src/money';

describe('parseMoney', () => {
  it.each([
    ['16.00 RON', 1600, 'RON'],
    ['106,824.81 RON', 10682481, 'RON'],
    ['€150.00', 15000, 'EUR'],
    ['£1,067.24', 106724, 'GBP'],
    ['4,830.00 HUF', 483000, 'HUF'],
    ['1.234,56 EUR', 123456, 'EUR'],
    ['4 830,00 HUF', 483000, 'HUF'],
    ['-€3.10', -310, 'EUR'],
    ['12,5 RON', 1250, 'RON'],
    ['1,000 RON', 100000, 'RON'],
  ])('%s', (text, minor, currency) => {
    expect(parseMoney(text)).toEqual({ minor, currency });
  });

  it('rejects text that is not an amount', () => {
    expect(parseMoney('Jan 3, 2026')).toBeNull();
    expect(parseMoney('Transaction Id: 69')).toBeNull();
    expect(parseMoney('Card: 535456******7817')).toBeNull();
  });
});
