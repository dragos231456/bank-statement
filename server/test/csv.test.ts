import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedCategories } from '../src/categorize/categorize';
import { amountParser, dateParser, decodeText, parseCsv } from '../src/import/csv';
import { genericCsv, genericKind } from '../src/import/genericCsv';
import { importFile, importParsed } from '../src/import/importer';
import { revolutCsv } from '../src/import/revolutCsv';
import type { ParsedStatement } from '../src/import/types';
import { type Db, openDb, setSetting } from '../src/db';

const noNetwork = (() => {
  throw new Error('no network in tests');
}) as unknown as typeof fetch;
const bytes = (text: string) => new TextEncoder().encode(text);

describe('reading CSV', () => {
  it('handles quotes, doubled quotes, newlines in fields and the delimiter', () => {
    expect(parseCsv('a,b,c\n"x, y","say ""hi""","two\nlines"\r\n\n1,2,3')).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'say "hi"', 'two\nlines'],
      ['1', '2', '3'],
    ]);
    expect(parseCsv('Data;Suma;Descriere\n01.02.2026;-12,50;Lidl')).toEqual([
      ['Data', 'Suma', 'Descriere'],
      ['01.02.2026', '-12,50', 'Lidl'],
    ]);
  });

  it('decodes UTF-8 with BOM, UTF-16 and Windows-1250', () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('Plată')]))).toBe('Plată');
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0, 0x42, 0]))).toBe('AB');
    expect(decodeText(new Uint8Array([0x50, 0x6c, 0x61, 0x74, 0xe3]))).toBe('Plată'); // 0xE3 is ă in Windows-1250
  });

  it('reads amounts with the decimal mark the file uses', () => {
    const ro = amountParser(['1.234,56', '-12,50', '3,1']);
    expect(ro('1.234,56')).toBe(123456);
    expect(ro('-12,50')).toBe(-1250);
    expect(ro('(3,10)')).toBe(-310);
    expect(ro('50,00 RON')).toBe(5000);
    const en = amountParser(['-12.5', '1,234.56', '100']);
    expect(en('-12.5')).toBe(-1250);
    expect(en('1,234.56')).toBe(123456);
    expect(en('100')).toBe(10000);
    expect(en('12.30-')).toBe(-1230);
    expect(en('')).toBeNull();
    expect(en('n/a')).toBeNull();
  });

  it('tells day-first from month-first by the whole file', () => {
    expect(dateParser(['05/01/2026', '25/01/2026'])('05/01/2026')).toBe('2026-01-05');
    expect(dateParser(['01/05/2026', '01/25/2026'])('01/05/2026')).toBe('2026-01-05');
    const p = dateParser([]);
    expect(p('2026-03-04 10:11:12')).toBe('2026-03-04');
    expect(p('04.03.2026')).toBe('2026-03-04');
    expect(p('4 Mar 2026')).toBe('2026-03-04');
    expect(p('04-mar-2026')).toBe('2026-03-04');
    expect(p('Mar 4, 2026')).toBe('2026-03-04');
    expect(p('total')).toBeNull();
  });
});

// The Revolut app's CSV export: Amount leaves the fee out, Balance is after both.
const REVOLUT = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
TOPUP,Current,2026-01-02 09:00:00,2026-01-02 09:00:01,Apple Pay top-up by *1234,500.00,0.00,RON,COMPLETED,500.00
CARD_PAYMENT,Current,2026-01-03 12:00:00,2026-01-04 08:00:00,Lidl,-45.10,0.00,RON,COMPLETED,454.90
TRANSFER,Current,2026-01-05 10:00:00,2026-01-05 10:00:00,To Ana Pop,-100.00,0.50,RON,COMPLETED,354.40
CARD_PAYMENT,Current,2026-01-06 10:00:00,,Pending Shop,-9.99,0.00,RON,PENDING,
CARD_PAYMENT,Current,2026-01-06 11:00:00,2026-01-06 11:00:00,Gone,-5.00,0.00,RON,REVERTED,
TRANSFER,Current,2026-01-07 10:00:00,2026-01-07 10:00:00,Transfer from Ana Pop,50.00,0.00,RON,COMPLETED,404.40
EXCHANGE,Current,2026-01-08 10:00:00,2026-01-08 10:00:00,Exchanged to EUR,-100.00,0.00,RON,COMPLETED,304.40
EXCHANGE,Current,2026-01-08 10:00:00,2026-01-08 10:00:00,Exchanged to EUR,20.10,0.00,EUR,COMPLETED,20.10
CARD_PAYMENT,Current,2026-01-09 10:00:00,2026-01-09 10:00:00,Wizz Air,-15.00,0.00,EUR,COMPLETED,5.10
TRANSFER,Savings,2026-01-09 10:00:00,2026-01-09 10:00:00,Deposit,10.00,0.00,RON,COMPLETED,10.00
`;

describe('Revolut CSV', () => {
  const rows = parseCsv(REVOLUT);
  it('is recognized by its header', () => {
    expect(revolutCsv.detect(rows)).toBe(true);
    expect(revolutCsv.detect(parseCsv('Date,Description,Amount\n2026-01-01,x,1'))).toBe(false);
  });

  it('splits currencies, keeps completed rows, adds the fee and reconciles', () => {
    const [ron, eur] = revolutCsv.parse(rows, { baseCurrency: null });
    expect(ron.currency).toBe('RON');
    expect(ron.reconciliation).toMatchObject({ ok: true, badRows: 0 });
    expect(ron.transactions.map((t) => [t.date, t.kind, t.description, t.amountMinor])).toEqual([
      ['2026-01-02', 'topup', 'Apple Pay top-up by *1234', 50000],
      ['2026-01-04', 'card_payment', 'Lidl', -4510],
      ['2026-01-05', 'transfer_out', 'Transfer to Ana Pop', -10050],
      ['2026-01-07', 'transfer_in', 'Transfer from Ana Pop', 5000],
      ['2026-01-08', 'exchange', 'Exchanged to EUR', -10000],
    ]);
    expect(ron.transactions[2]).toMatchObject({ feeMinor: 50, details: { to: 'Ana Pop' } });
    expect(ron.summary).toEqual({ openingMinor: 0, outMinor: 24560, inMinor: 55000, closingMinor: 30440 });
    expect(ron.skipped).toEqual([
      { section: 'Pending', rows: 1 },
      { section: 'Reverted', rows: 1 },
      { section: 'Savings (other Revolut product)', rows: 1 },
    ]);
    expect(eur.reconciliation.ok).toBe(true);
    expect(eur.transactions.map((t) => t.kind)).toEqual(['exchange', 'card_payment']);
    expect(eur.skipped).toEqual([]);
  });
});

describe('any bank CSV', () => {
  // Romanian export: semicolons, decimal comma, debit/credit columns, newest first, no currency column.
  const RO = `Extras de cont;;;;
Titular: POP ION;;;;
Data tranzactiei;Descriere;Beneficiar / Platitor;Debit;Credit;Sold
10.02.2026;Incasare salariu;ACME SOFTWARE SRL;;12.000,00;12.399,50
09.02.2026;Transfer catre Revolut;REVOLUT BANK UAB;500,00;;399,50
08.02.2026;Tranzactie comerciant POS;LIDL RO-218 CLUJ-NAPOCA;45,50;;899,50
08.02.2026;Retragere numerar ATM;;100,00;;945,00
07.02.2026;Plata;POP ANA;55,00;;1.045,00
Total;;;700,50;12.000,00;
`;
  const rows = parseCsv(RO);

  it('finds the header under the title rows and reads every column', () => {
    expect(genericCsv.detect(rows)).toBe(true);
    const [st] = genericCsv.parse(rows, { baseCurrency: 'RON' });
    expect(st.currency).toBe('RON');
    expect(st.transactions.map((t) => [t.date, t.kind, t.description, t.amountMinor])).toEqual([
      ['2026-02-07', 'transfer_out', 'Transfer to POP ANA', -5500],
      ['2026-02-08', 'atm', 'Cash withdrawal', -10000],
      ['2026-02-08', 'card_payment', 'Lidl', -4550],
      ['2026-02-09', 'transfer_out', 'Transfer to REVOLUT BANK UAB', -50000],
      ['2026-02-10', 'transfer_in', 'Transfer from ACME SOFTWARE SRL', 1200000],
    ]);
    expect(st.transactions[4].details.from).toBe('ACME SOFTWARE SRL');
    // Balances check out in date order; the assumed currency is said, so the import is not "ok".
    expect(st.reconciliation.badRows).toBe(0);
    expect(st.reconciliation.messages).toEqual(['The file names no currency, so RON (your main currency) was assumed.']);
    expect(st.skipped).toEqual([{ section: 'Rows without a date or amount (totals, notes)', rows: 1 }]);
  });

  it('reads a currency column and splits by it; amounts may be signed in one column', () => {
    const st = genericCsv.parse(parseCsv('Date,Description,Amount,Currency\n2026-01-01,Coffee,-3.50,EUR\n2026-01-01,Coffee,-3.50,EUR\n2026-01-02,Tesco,-10,GBP'), { baseCurrency: 'RON' });
    expect(st.map((s) => [s.currency, s.transactions.length])).toEqual([
      ['EUR', 2],
      ['GBP', 1],
    ]);
    expect(st[0].transactions.map((t) => t.occurrence)).toEqual([0, 1]);
    expect(st[0].reconciliation.ok).toBe(false); // no balance column, nothing to check against
  });

  it('refuses a file without a currency when there is no main currency yet', () => {
    expect(() => genericCsv.parse(parseCsv('Date,Description,Amount\n2026-01-01,Coffee,-3.50'), { baseCurrency: null })).toThrow(/no currency/);
  });

  it('infers kinds from wording', () => {
    expect(genericKind('Card purchase Lidl', true, false)).toBe('card_payment');
    expect(genericKind('Refund Lidl', false, false)).toBe('refund');
    expect(genericKind('Comision administrare', true, false)).toBe('fee');
    expect(genericKind('Something', true, false)).toBe('card_payment');
    expect(genericKind('Something', false, false)).toBe('transfer_in');
    expect(genericKind('Something', true, true)).toBe('transfer_out');
  });
});

describe('importing CSV', () => {
  let dir: string;
  let db: Db;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-csv-'));
    db = openDb(':memory:');
    seedCategories(db);
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM transactions').get() as { n: number }).n;

  it('imports a CSV, refuses the same file twice, and keeps identical rows', async () => {
    setSetting(db, 'base_currency', 'EUR');
    const file = bytes('Date,Description,Amount\n2026-01-01,Coffee,-3.50\n2026-01-01,Coffee,-3.50\n');
    const r = await importFile(db, 'a.csv', file, noNetwork);
    expect(r.error).toBeNull();
    expect(r.statements[0]).toMatchObject({ bank: 'CSV', currency: 'EUR', added: 2 });
    const again = await importFile(db, 'a.csv', file, noNetwork);
    expect(again.statements[0].alreadyImported).toBe(true);
    expect(count()).toBe(2);
  });

  it('skips rows already imported from a PDF of the same account', async () => {
    // What the Revolut PDF gave for the same days: ids instead of no ids, the amount with the fee.
    const pdf: ParsedStatement = {
      ...revolutCsv.parse(parseCsv(REVOLUT), { baseCurrency: null })[0],
      bank: 'Revolut',
    };
    pdf.transactions = pdf.transactions.slice(0, 3).map((t, i) => ({ ...t, externalId: `pdf-${i}`, date: i === 1 ? '2026-01-03' : t.date }));
    await importParsed(db, 'statement.pdf', 'sha-pdf', [pdf], noNetwork);
    expect(count()).toBe(3);

    const r = await importFile(db, 'revolut.csv', bytes(REVOLUT), noNetwork);
    const ron = r.statements.find((s) => s.currency === 'RON')!;
    expect(ron).toMatchObject({ added: 2, duplicates: 3 });
    expect(count()).toBe(3 + 2 + 2);
  });

  it('explains files it cannot read', async () => {
    expect((await importFile(db, 'notes.csv', bytes('hello\nworld'), noNetwork)).error).toMatch(/no date and amount columns/);
    expect((await importFile(db, 'book.xlsx', bytes('PK..'), noNetwork)).error).toMatch(/save the sheet as CSV/);
  });
});
