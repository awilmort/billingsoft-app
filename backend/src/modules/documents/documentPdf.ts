import { renderPdf } from '../printing/pdf';
import { printedDocument, type PrintedDocument } from '../printing/printedDocument';
import type { EcfDocumentAttributes } from './ecfDocument.model';

type Printable = Pick<
  EcfDocumentAttributes,
  'xml' | 'environment' | 'summaryXml' | 'contingencyId'
>;

/** What the printed representation of an issued document shows, read from its signed XML. */
export const printOf = (document: Printable): PrintedDocument =>
  printedDocument(document.xml, {
    environment: document.environment,
    summarized: !!document.summaryXml,
    contingency: !!document.contingencyId,
  });

/** The printed representation (PDF) of an issued document, rendered from its signed XML. */
export const renderDocumentPdf = (document: Printable): Promise<Buffer> =>
  renderPdf(printOf(document));
