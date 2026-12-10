// Prints the positioned text lines of a PDF, for parser development.
// Usage: npm run dump-pdf -- <file.pdf> [--json]
import fs from 'node:fs';
import { pdfToLines } from '../src/import/pdfText';

const file = process.argv[2];
if (!file) {
  console.error('Usage: dump-pdf <file.pdf> [--json]');
  process.exit(1);
}
const lines = await pdfToLines(new Uint8Array(fs.readFileSync(file)));
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(lines, null, 1));
} else {
  for (const l of lines) {
    console.log(`p${l.page} y${String(l.y).padStart(6)} | ` + l.items.map((i) => `[${i.x}-${i.right}] ${i.text}`).join('  '));
  }
}
