// Read the text out of a PDF in the browser, with no AI model involved.
//
// Owner report 2026-12-10: Alfred answered "the PDF text could not be read"
// for a terms & conditions PDF. Only Claude and Gemini can read PDFs, and
// when those keys are missing or over their limit the file never reached
// the model. Most PDFs (made in Word, Google Docs, etc.) carry their text,
// so we pull it out here and every model, even text-only ones, can read it.
// pdf.js loads only when a PDF is attached, so the main app stays small.

const MAX_PAGES = 60;

export async function pdfToText(data: ArrayBuffer | Uint8Array): Promise<string> {
  const pdfjs: any = await import("pdfjs-dist");
  const workerUrl: string = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pages: string[] = [];
  for (let p = 1; p <= Math.min(doc.numPages, MAX_PAGES); p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    let line = "";
    const lines: string[] = [];
    for (const item of content.items as any[]) {
      if (typeof item.str !== "string") continue;
      line += item.str;
      if (item.hasEOL) { lines.push(line); line = ""; }
    }
    if (line) lines.push(line);
    pages.push(lines.map(l => l.replace(/\s+$/g, "")).join("\n"));
  }
  await doc.destroy?.();
  return pages.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

// Scanned PDFs have no text layer; tiny results mean "use the AI reader".
export const hasUsableText = (text: string): boolean => text.replace(/\s/g, "").length >= 80;
