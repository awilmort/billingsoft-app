import { renderPdf } from '../printing/pdf';
import { printedDocument } from '../printing/printedDocument';
import type { EcfDocumentAttributes } from './ecfDocument.model';

/** The printed representation (PDF) of an issued document, rendered from its signed XML. */
export function renderDocumentPdf(
  document: Pick<EcfDocumentAttributes, 'xml' | 'environment' | 'summaryXml' | 'contingencyId'>,
): Promise<Buffer> {
  return renderPdf(
    printedDocument(document.xml, {
      environment: document.environment,
      summarized: !!document.summaryXml,
      contingency: !!document.contingencyId,
    }),
  );
}
