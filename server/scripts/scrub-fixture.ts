// Turns a real statement into a test fixture: positioned lines as JSON with personal data replaced.
// Usage: npm run scrub-fixture -w server -- <file.pdf> <out.json>
// Amounts and merchant names are kept so the parser and reconciliation can be tested.
import fs from 'node:fs';
import { pdfToLines, type TextLine } from '../src/import/pdfText';

const [file, out] = process.argv.slice(2);
if (!file || !out) {
  console.error('Usage: scrub-fixture <file.pdf> <out.json>');
  process.exit(1);
}
const lines = await pdfToLines(new Uint8Array(fs.readFileSync(file)));

// People named in transfers become PERSON 01, PERSON 02, ...
const people = new Map<string, string>();
for (const l of lines) {
  const m = /Transfer (?:to|from) (.+)$/.exec(l.items.find((i) => /^Transfer (to|from) /.test(i.text))?.text ?? '');
  if (m && !people.has(m[1])) people.set(m[1], `PERSON ${String(people.size + 1).padStart(2, '0')}`);
}
let txCounter = 0;

// The account holder's name can also show up inside merchant descriptors.
const firstSectionY = lines.find((l) => l.page === 1 && /^Balance summary$/.test(l.text))?.y ?? 0;
const holderLine = lines.find((l) => l.page === 1 && l.y > 120 && l.y < firstSectionY);
const holderWords = (holderLine?.items[0].text ?? '').split(/\s+/).filter((w) => /^\p{L}{3,}$/u.test(w));

function scrub(text: string): string {
  let t = text;
  for (const w of holderWords) t = t.replace(new RegExp(w, 'giu'), 'Holder');
  for (const [name, alias] of people) t = t.split(name).join(alias);
  t = t.replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/g, 'XX00SCRUB0000000000');
  t = t.replace(/\d{6}\*{6}\d{4}/g, '000000******0000');
  t = t.replace(/\*\d{4}\b/g, '*0000');
  t = t.replace(/^Transaction Id: .+$/, () => `Transaction Id: tx-${String(++txCounter).padStart(4, '0')}`);
  t = t.replace(/^Reference: .+$/, 'Reference: scrubbed');
  return t;
}

// Account holder block on page 1 (name, address, IBANs) is dropped.
const firstSection = lines.find((l) => l.page === 1 && /^Balance summary$/.test(l.text));
const kept: TextLine[] = lines
  .filter((l) => !(l.page === 1 && firstSection && l.y > 120 && l.y < firstSection.y))
  .map((l) => {
    const items = l.items.map((i) => ({ ...i, text: scrub(i.text) }));
    return { ...l, items, text: items.map((i) => i.text).join(' ') };
  });
fs.writeFileSync(out, JSON.stringify(kept));
console.log(`${kept.length} lines, ${people.size} people renamed -> ${out}`);
