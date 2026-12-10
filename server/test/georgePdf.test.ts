import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db';
import { seedCategories } from '../src/categorize/categorize';
import { importPdf } from '../src/import/importer';
import { cleanMerchant, georgePdf, joinWrapped } from '../src/import/georgePdf';
import { pdfToLines, type TextLine } from '../src/import/pdfText';
import { nameWords, sameName } from '../src/merchants/normalize';

// A synthetic statement in the BCR George layout (positions copied from a real one), so no personal data is stored.
type Item = [x: number, right: number, text: string];
let page = 1;
let y = 10;
const lines: TextLine[] = [];
const line = (...items: Item[]) => {
  y += 8;
  lines.push({ page, y, items: items.map(([x, right, text]) => ({ x, right, y, text })), text: items.map((i) => i[2]).join(' ') });
};
const newPage = (bankName: string) => {
  page++;
  y = 10;
  line([287, 427.8, bankName]);
  line([179.4, 414.6, 'ACCOUNT STATEMENT #5 of: 12/10/2026']);
  line([209.7, 384.3, 'period: 01/01/2026 - 04/01/2026']);
};
const header = () => {
  line([14, 71.3, 'Operation Date'], [169, 214.3, 'Explanation'], [350, 411.8, 'Oper. Reference'], [480, 500, 'Debit'], [556.9, 580, 'Credit']);
  line([14, 54.9, 'Value Date'], [350, 362.4, 'Bill']);
  line([14, 85.1, 'Final transactions:']);
};
const row = (date: string, first: string, ref: string, debit: string, credit: string) =>
  line([14, 68.5, date], [76, 335, first], [348, 410.3, ref], [500 - debit.length * 5, 500, debit], [580 - credit.length * 5, 580, credit]);
const more = (text: string) => line([76, 335, text]);

line([283, 420.2, 'BANCA COMERCIALA ROMANA S.A.']);
line([179.4, 414.6, 'ACCOUNT STATEMENT #5 of: 12/10/2026']);
line([209.7, 384.3, 'period: 01/01/2026 - 04/01/2026']);
line([14, 41.5, 'Owner:'], [85, 142.8, 'Pop Ion']);
line([14, 80.2, 'Product currency'], [85, 102.8, 'RON']);
// Day 1: salary, then a card payment whose explanation continues on page 2.
line([14, 34, 'Date:'], [115, 155, '01/05/2026'], [413.4, 500, 'Initial amount balance:'], [548.9, 580, '1,000.00']);
header();
row('01/05/2026 09:04', 'Tranzactie efectuata prin George Banking BCR Referinta 1, data', '2026010500000001', '0.00', '5,000.00');
more('valutei 05-01-2026, Decontare -Platitor: ACME SOFTWARE SRL;');
more('RO00RNCB0000000000000001; CODFISC 1; BCR CLUJ');
more('MEMORANDUMULUI-Beneficiar: Pop Ion; RO00RNCB0000000000000002;');
more('BCR BCR Digital-Detalii: Salariu luna decembrie');
row('01/05/2026 18:00', 'Apple Pay, Tranzactie comerciant - Tranz: Nr card 500000XXXXXX1234, token', '2026010500000002', '150.00', '0.00');
line([279.8, 321.7, 'Page 1 of 2']);
newPage('ROMANIAN COMMERCIAL BANK S.A.');
more('XX0000, device iPhone, Ref 1, Suma platita 150 RON. Comision: 0');
more('RON. Locatie: 000UM000 RO SALON LUNA NORD CLUJ-NAPOCA. Data_Ora: 09-01-');
more('2026 14:27:56');
line([282.9, 354, 'Final transactions:'], [478.6, 500, '150.00'], [548.9, 580, '5,000.00']);
line([269.6, 354, 'Final amount balance:'], [548.9, 580, '5,850.00']);
// Day 2: card top-up of a Revolut account, transfer to the owner's own account, cash, money from Maria-Elena.
line([14, 34, 'Date:'], [115, 155, '01/06/2026'], [413.4, 500, 'Initial amount balance:'], [548.9, 580, '5,850.00']);
header();
row('01/06/2026 10:00', 'Apple Pay, Tranzactie comerciant - Tranz: Nr card 500000XXXXXX1234, token', '2026010600000003', '1,000.00', '0.00');
more('XX0000, device iPhone, Ref 2, Suma platita 1000 RON. Comision: 0 RON.');
more('Locatie: IE Revolut**0000* Dublin. Data_Ora: 06-01-2026 10:00:00');
row('01/06/2026 11:00', 'Tranzactie efectuata prin George Banking BCR Referinta 2, data', '2026010600000004', '500.00', '0.00');
more('valutei 06-01-2026, Plata Instant -Platitor: Pop Ion;');
more('RO00RNCB0000000000000002; BCR BCR Digital-Beneficiar: ION POP;');
more('RO00REVO0000000000000003-Detalii: Economii');
row('01/06/2026 12:00', 'Apple Pay, Retragere numerar - Tranz: Nr card 500000XXXXXX1234, token XX0000,', '2026010600000005', '100.00', '0.00');
more('device iPhone, Ref 3, Suma retrasa 100 RON. Comision: 0 RON.');
more('Locatie: ATM000 RO STR.EXEMPLU NR.1 CLUJ-NAPOCA. Data_Ora: 06-01-2026 12:00:00');
row('01/06/2026 13:00', 'Referinta 3, data valutei 06-01-2026, Plata Instant -Platitor: IONESCU', '2026010600000006', '0.00', '200.00');
more('M MARIA-ELENA PERSOANA FIZICA; RO00BTRL0000000000000004; BT-Beneficiar: Pop');
more('Ion; RO00RNCB0000000000000002; BCR-Detalii: Pizza');
line([282.9, 354, 'Final transactions:'], [472.8, 500, '1,600.00'], [558.6, 580, '200.00']);
line([269.6, 354, 'Final amount balance:'], [548.9, 580, '4,450.00']);
line([14, 195.6, 'Total transactions completed during the period:'], [235, 322.1, '01/01/2026 - 04/01/2026'], [468.9, 500, '1,750.00'], [548.9, 580, '5,200.00']);
line([14, 107.7, 'Final amount balance at:'], [235, 275, '04/01/2026'], [548.9, 580, '4,450.00']);
line([14, 560.2, 'By this account statement we confirm that the deposit ... 100,000 per depositor']);
line([279.8, 321.7, 'Page 2 of 2']);

describe('BCR George parser', () => {
  const [st] = georgePdf.parse(lines);
  const tx = st.transactions;

  it('detects the format and reads the account', () => {
    expect(georgePdf.detect(lines)).toBe(true);
    expect(st).toMatchObject({ bank: 'BCR', currency: 'RON', owner: 'Pop Ion', periodFrom: '2026-01-01', periodTo: '2026-04-01' });
    expect(st.summary).toEqual({ openingMinor: 100000, outMinor: 175000, inMinor: 520000, closingMinor: 445000 });
  });

  it('reconciles every day and the period', () => {
    expect(st.reconciliation).toMatchObject({ ok: true, messages: [] });
    expect(tx).toHaveLength(6);
  });

  it('reads the salary as money in from the employer', () => {
    expect(tx[0]).toMatchObject({ date: '2026-01-05', kind: 'transfer_in', amountMinor: 500000, description: 'Transfer from ACME SOFTWARE SRL', externalId: '2026010500000001' });
    expect(tx[0].details.reference).toBe('Salariu luna decembrie');
  });

  it('reads a card payment whose explanation continues after a page break', () => {
    expect(tx[1]).toMatchObject({ kind: 'card_payment', amountMinor: -15000, description: 'Salon Luna Nord', details: { cardLast4: '1234' } });
  });

  it('reads a card top-up of another bank as a card payment (paired with the other side on import), and a transfer to the owner as internal', () => {
    expect(tx[2]).toMatchObject({ kind: 'card_payment', description: 'Revolut', amountMinor: -100000 });
    expect(tx[3]).toMatchObject({ kind: 'internal', description: 'To own account', amountMinor: -50000 });
  });

  it('reads cash withdrawals and money from people', () => {
    expect(tx[4]).toMatchObject({ kind: 'atm', description: 'Cash withdrawal', amountMinor: -10000 });
    expect(tx[5]).toMatchObject({ kind: 'transfer_in', amountMinor: 20000, details: { from: 'IONESCU M MARIA-ELENA PERSOANA FIZICA', reference: 'Pizza' } });
  });

  it('flags a day that doesn’t add up', () => {
    const broken = lines.map((l) => (l.text.startsWith('Final amount balance: ') && l.items[1].text === '5,850.00' ? { ...l, items: [l.items[0], { ...l.items[1], text: '5,800.00' }] } : l));
    const [b] = georgePdf.parse(broken);
    expect(b.reconciliation.ok).toBe(false);
    expect(b.reconciliation.messages.join(' ')).toMatch(/2026-01-05/);
  });
});

describe('helpers', () => {
  it('joins wrapped lines, gluing dates cut at a dash', () => {
    expect(joinWrapped(['Data_Ora: 06-01-', '2026 15:46:29', 'next'])).toBe('Data_Ora: 06-01-2026 15:46:29 next');
  });

  it.each([
    ['SALON LUNA NORD CLUJ-NAPOCA', 'Salon Luna Nord'],
    ['NORDLINE TRADING SRL - CJ', 'Nordline Trading'],
    ['OMV 1079', 'Omv'],
    ['LIDL RO-218', 'Lidl'],
    ['MPY*pizzeriabella', 'pizzeriabella'],
    ['PayU*istyle.ro', 'istyle.ro'],
    ['JYSK ROMANIA SRL BUCURESTI', 'Jysk Romania'],
    ['DIGI RO Iulius Mall ClujNapoca', 'DIGI RO Iulius Mall'],
  ])('cleans %s', (raw, clean) => expect(cleanMerchant(raw)).toBe(clean));

  it('matches a person however a bank prints the name', () => {
    expect(sameName('IONESCU M MARIA-ELENA PERSOANA FIZICA', 'MARIA-ELENA IONESCU')).toBe(true);
    expect(sameName('Dl Popescu Andrei', 'POPESCU ANDREI')).toBe(true);
    expect(sameName('Maria', 'Maria-Elena Ionescu')).toBe(false);
    expect(nameWords('Dl.')).toBe('');
  });

});

// The real statements stay on this machine (samples/ is gitignored); check them when present.
// Real statements, if any are on this machine: samples/<anything>/george/*.pdf (git-ignored).
const samples = path.join(import.meta.dirname, '../../samples');
const realDir = fs.existsSync(samples) ? ([samples, ...fs.readdirSync(samples, { recursive: true }).map((d) => path.join(samples, String(d)))].find((d) => path.basename(d) === 'george' && fs.statSync(d).isDirectory()) ?? '') : '';
const real = realDir ? fs.readdirSync(realDir).filter((f) => f.endsWith('.pdf')) : [];
describe.skipIf(real.length === 0)('real BCR statements (local only)', () => {
  it.each(real)('%s reconciles', async (f) => {
    const [st] = georgePdf.parse(await pdfToLines(new Uint8Array(fs.readFileSync(path.join(realDir, f)))));
    expect(st.reconciliation.messages).toEqual([]);
    expect(st.transactions.length).toBeGreaterThan(0);
  });

  it('stores each file under its own hash, so a second statement of the same account is imported', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-george-'));
    const db = openDb(':memory:');
    try {
      seedCategories(db);
      const noNetwork = (() => {
        throw new Error('no network in tests');
      }) as unknown as typeof fetch;
      for (const f of real.slice(0, 2)) {
        const bytes = new Uint8Array(fs.readFileSync(path.join(realDir, f)));
        const sha = crypto.createHash('sha256').update(bytes).digest('hex');
        const r = await importPdf(db, f, bytes, noNetwork);
        expect(r.statements[0].alreadyImported).toBe(false);
        expect(r.statements[0].added).toBeGreaterThan(0);
        expect(db.prepare('SELECT sha256 FROM imports WHERE id = ?').get(r.statements[0].importId)).toEqual(expect.objectContaining({ sha256: sha }));
      }
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
