import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/**
 * A gap (in points) between two pieces of text wider than kerning: a space a reader sees. Kerning
 * can also pull a piece back over the previous one (a negative gap): still one word.
 */
const WORD_GAP = 1;

/**
 * The text of each page of a PDF, as a reader sees it: pieces of text are joined with a space only
 * where the page shows a gap between them (a renderer may split one word at a kerning adjustment).
 */
export async function pdfPages(pdf: Buffer): Promise<string[]> {
  const loading = getDocument({ data: new Uint8Array(pdf), verbosity: 0 });
  const document = await loading.promise;
  const pages: string[] = [];
  for (let number = 1; number <= document.numPages; number++) {
    const content = await (await document.getPage(number)).getTextContent();
    let text = '';
    let previous: { x: number; y: number; width: number } | undefined;
    for (const item of content.items) {
      if (!('str' in item) || item.str === '') continue;
      const [, , , , x, y] = item.transform as number[];
      const adjoining =
        previous && previous.y === y && x! - (previous.x + previous.width) < WORD_GAP;
      text += (text && !adjoining ? ' ' : '') + item.str;
      previous = { x: x!, y: y!, width: item.width };
    }
    pages.push(text.replace(/\s+/g, ' '));
  }
  await loading.destroy();
  return pages;
}
