import { ecfTypeSchema, type EcfType } from '@billingsoft/shared';
import { dgiiDateTime } from '../ecf/ecfXml';
import { dgiiSchemaTree } from './dgiiSchemaTrees';
import { rowToXml, xmlLeafLines } from './setToXml';
import type { SheetRow } from './workbook';

/**
 * DGII's two test data sets (the certification wizard), as the Excel files DGII gives the
 * applicant: what each row becomes, before it is signed. Nothing here is computed: a row is the
 * document (setToXml.ts), because DGII compares what it receives with what it gave.
 */

/** The set cannot be used: `message` says why, for the Organization to read. */
export class SetImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetImportError';
  }
}

/** An unsigned e-CF built from a row of the ECF sheet. */
export interface UnsignedSetEcf {
  type: EcfType;
  encf: string;
  fileName: string;
  xml: string;
}

function sheetOf(sheets: Record<string, SheetRow[]>, name: string): SheetRow[] {
  const rows = sheets[name];
  if (!rows || rows.length === 0) {
    throw new SetImportError(`El archivo no tiene la hoja ${name}, o está vacía.`);
  }
  return rows;
}

/** What the converter said about a row, in the Organization's terms. */
function converted<T>(label: string, build: () => T): T {
  try {
    return build();
  } catch (err) {
    throw new SetImportError(`${label}: ${(err as Error).message}.`);
  }
}

/**
 * The e-CFs of the data set's ECF sheet, unsigned and in the order of the sheet, each stamped as
 * signed at `signedAt`. Refuses a row issued by anyone but `rnc`: the key signs only for its own
 * taxpayer, and the set DGII gave is for one.
 */
export function unsignedEcfs(
  sheets: Record<string, SheetRow[]>,
  rnc: string,
  signedAt: Date,
): UnsignedSetEcf[] {
  return sheetOf(sheets, 'ECF').map((row) => {
    const label = row.CasoPrueba || row.ENCF || 'Una fila';
    if (row.RNCEmisor !== rnc) {
      throw new SetImportError(
        `${label}: el set es para el RNC ${row.RNCEmisor ?? '(sin RNC)'}, no para ${rnc}.`,
      );
    }
    const type = ecfTypeSchema.safeParse(row.TipoeCF);
    if (!type.success) throw new SetImportError(`${label}: el tipo ${row.TipoeCF} no existe.`);
    const xml = converted(label, () =>
      rowToXml(dgiiSchemaTree(type.data), { ...row, FechaHoraFirma: dgiiDateTime(signedAt) }),
    );
    return { type: type.data, encf: row.ENCF!, fileName: `${rnc}${row.ENCF}.xml`, xml };
  });
}

/** The RFCE sheet's rows: the consumer invoices under DOP 250,000, each as DGII wants its summary. */
export const summaryRows = (sheets: Record<string, SheetRow[]>) => sheetOf(sheets, 'RFCE');

/**
 * What differs between the summary DGII's sheet says (`row`, with the security code of the signed
 * e-CF it summarizes) and the summary BillingSoft built from that e-CF: empty when they are the
 * same document. DGII checks it, so the Organization learns of a difference before sending.
 */
export function summaryDifferences(
  row: SheetRow,
  builtSummaryXml: string,
  securityCode: string,
): string[] {
  const expected = xmlLeafLines(
    converted(row.ENCF ?? 'Un resumen', () =>
      rowToXml(dgiiSchemaTree('RFCE'), { ...row, CodigoSeguridadeCF: securityCode }),
    ),
  );
  const built = xmlLeafLines(builtSummaryXml);
  return [
    ...expected.filter((line) => !built.includes(line)).map((line) => `El set dice ${line}`),
    ...built.filter((line) => !expected.includes(line)).map((line) => `BillingSoft generó ${line}`),
  ];
}

/** An unsigned commercial approval built from a row of the approvals set. */
export interface UnsignedApproval {
  /** The e-NCF of the e-CF it decides on. */
  encf: string;
  type: EcfType;
  xml: string;
}

/**
 * The approvals of the approvals set: its only sheet (or the one named ACECF), each row an ACECF
 * as the row says. DGII leaves the time of the approval to the one who approves, so a row that
 * does not say it is approved at `approvedAt`.
 */
export function unsignedApprovals(
  sheets: Record<string, SheetRow[]>,
  approvedAt: Date,
): UnsignedApproval[] {
  const names = Object.keys(sheets);
  const name = names.includes('ACECF') ? 'ACECF' : names.length === 1 ? names[0]! : undefined;
  if (!name) {
    throw new SetImportError('No encontramos la hoja de aprobaciones comerciales en el archivo.');
  }
  return sheetOf(sheets, name).map((row, index) => {
    const label = `Fila ${index + 2}`;
    const xml = converted(label, () =>
      rowToXml(dgiiSchemaTree('ACECF'), {
        ...row,
        FechaHoraAprobacionComercial: row.FechaHoraAprobacionComercial || dgiiDateTime(approvedAt),
      }),
    );
    const { encf, type } = converted(label, () => ecfFactsOfApproval(xml));
    return { encf, type, xml };
  });
}

/** The e-NCF an approval decides on, and its type. */
function ecfFactsOfApproval(xml: string): { encf: string; type: EcfType } {
  const encf = /<eNCF>(E\d{12})<\/eNCF>/.exec(xml)?.[1];
  const type = ecfTypeSchema.safeParse(encf?.slice(1, 3));
  if (!encf || !type.success) throw new Error('la aprobación no dice a qué e-CF corresponde');
  return { encf, type: type.data };
}
