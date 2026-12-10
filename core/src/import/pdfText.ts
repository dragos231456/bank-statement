import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** In the browser pdfjs reads PDFs in a worker: pass the URL of pdfjs-dist's legacy/build/pdf.worker.min.mjs. */
export function setPdfWorker(src: string) {
  GlobalWorkerOptions.workerSrc = src;
}

/** One text item placed on the page. Coordinates are in PDF points, y grows downwards. */
export interface TextItem {
  text: string;
  x: number;
  right: number;
  y: number;
}

/** Items that share a baseline, sorted left to right. */
export interface TextLine {
  page: number;
  y: number;
  items: TextItem[];
  /** Items joined with single spaces. */
  text: string;
}

const LINE_TOLERANCE = 2;

/** Reads a PDF and returns its text as positioned lines, page by page, top to bottom. */
export async function pdfToLines(data: Uint8Array): Promise<TextLine[]> {
  const doc = await getDocument({ data, useSystemFonts: false, verbosity: 0 }).promise;
  const lines: TextLine[] = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const height = page.getViewport({ scale: 1 }).height;
      const content = await page.getTextContent();
      const items: TextItem[] = [];
      for (const it of content.items) {
        if (!('str' in it)) continue;
        const text = it.str.replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const x = it.transform[4];
        items.push({ text, x, right: x + it.width, y: height - it.transform[5] });
      }
      lines.push(...groupLines(items, p));
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return lines;
}

export function groupLines(items: TextItem[], page: number): TextLine[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const groups: TextItem[][] = [];
  for (const it of sorted) {
    const last = groups.at(-1);
    if (last && Math.abs(last[0].y - it.y) <= LINE_TOLERANCE) last.push(it);
    else groups.push([it]);
  }
  return groups.map((g) => {
    g.sort((a, b) => a.x - b.x);
    return { page, y: round(g[0].y), items: g.map((i) => ({ ...i, x: round(i.x), right: round(i.right), y: round(i.y) })), text: g.map((i) => i.text).join(' ') };
  });
}

const round = (n: number) => Math.round(n * 10) / 10;
