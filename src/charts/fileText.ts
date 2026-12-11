// Turns an uploaded file into delimited text for parseHistory: CSV/TXT/JSON as is, spreadsheets via SheetJS,
// PDFs via pdf.js (text items grouped into rows by position, cells separated by tabs). Loaded on demand.

export const HISTORY_ACCEPT = '.csv,.txt,.tsv,.json,.xlsx,.xlsm,.xls,.ods,.numbers,.pdf,text/csv,application/json,application/pdf';

export async function fileToText(f: File): Promise<{ text: string; note?: string }> {
  const name = f.name.toLowerCase();
  if (/\.(xlsx|xlsm|xls|ods|numbers)$/.test(name)) return sheetToText(await f.arrayBuffer());
  if (name.endsWith('.pdf') || f.type === 'application/pdf') return pdfToText(await f.arrayBuffer());
  return { text: await f.text() };
}

async function sheetToText(buf: ArrayBuffer) {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: true });
  // use the sheet with the most rows
  let best = wb.SheetNames[0];
  let rows = -1;
  for (const n of wb.SheetNames) {
    const r = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1 }).length;
    if (r > rows) { rows = r; best = n; }
  }
  const text = XLSX.utils.sheet_to_csv(wb.Sheets[best], { FS: '\t', dateNF: 'yyyy-mm-dd hh:mm:ss', blankrows: false });
  return { text: text.replace(/ 00:00:00(?=\t|$)/gm, ''), note: wb.SheetNames.length > 1 ? `Read sheet "${best}" (${rows} rows) of ${wb.SheetNames.length}.` : undefined };
}

async function pdfToText(buf: ArrayBuffer) {
  const pdfjs = await import('pdfjs-dist');
  const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const out: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const items = (content.items as { str: string; transform: number[]; width: number; height: number }[]).filter((i) => i.str.trim());
    // group into rows by baseline (tolerance ~ half a line), then order cells left to right
    const rowsByY: { y: number; cells: { x: number; end: number; s: string }[] }[] = [];
    for (const it of items) {
      const y = it.transform[5];
      const tol = Math.max(2, (it.height || 10) * 0.5);
      let row = rowsByY.find((r) => Math.abs(r.y - y) <= tol);
      if (!row) { row = { y, cells: [] }; rowsByY.push(row); }
      row.cells.push({ x: it.transform[4], end: it.transform[4] + it.width, s: it.str.trim() });
    }
    rowsByY.sort((a, b) => b.y - a.y);
    for (const r of rowsByY) {
      r.cells.sort((a, b) => a.x - b.x);
      // merge pieces of one cell (small gaps); a wider gap starts a new column
      let line = '';
      let prevEnd = -Infinity;
      for (const c of r.cells) {
        line += line ? (c.x - prevEnd > 6 ? '\t' : ' ') : '';
        line += c.s;
        prevEnd = c.end;
      }
      out.push(line);
    }
  }
  return { text: out.join('\n'), note: `Read ${doc.numPages} PDF page${doc.numPages > 1 ? 's' : ''}.` };
}
