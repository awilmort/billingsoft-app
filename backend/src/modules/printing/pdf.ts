import { createRequire } from 'node:module';
import { formatAmount, LEGAL_TIP_RATE } from '@billingsoft/shared';
import PDFDocument from 'pdfkit';
import type { PrintedDocument, PrintedLine } from './printedDocument';
import { timbreQr } from './timbre';

/**
 * Renders a printed representation as a PDF (implementation plan 6.2), laid out as "Informe
 * Técnico e-CF" §18.2 orders it: the document's type and number top right, the issuer top left and
 * the customer below it, the lines, the totals, and the QR code bottom left with the security code
 * and signing time beneath it. US Letter, in Inter (the brand's typeface, SIL Open Font License),
 * embedded: DGII requires a print to stay legible for 10 years (§18.1), which a PDF relying on the
 * reader's fonts cannot promise.
 *
 * A document whose lines overflow one page continues on the next, with the QR on every page. DGII's
 * own pagination (the e-CF's `Paginacion` section and per-page subtotals) is not generated yet.
 */

const MM = 72 / 25.4;
const PAGE = { width: 612, height: 792 };
const MARGIN = 15 * MM;
const CONTENT_WIDTH = PAGE.width - 2 * MARGIN;

/**
 * The QR code: at least 22 × 22 mm, at least 2 cm from the page's edges, with 3 mm clear around it
 * (§18.2.3).
 */
export const QR_LAYOUT = { size: 28 * MM, edge: 20 * MM, clearance: 3 * MM };
const QR_TOP = PAGE.height - QR_LAYOUT.edge - QR_LAYOUT.size;
/** Below this, the page belongs to the QR code and the text under it. */
const CONTENT_BOTTOM = QR_TOP - QR_LAYOUT.clearance - 4 * MM;

const resolveFont = (file: string) =>
  createRequire(import.meta.url).resolve(`@expo-google-fonts/inter/${file}`);
const FONT = resolveFont('400Regular/Inter_400Regular.ttf');
const BOLD = resolveFont('700Bold/Inter_700Bold.ttf');

/** The table's columns, left to right. */
const COLUMNS = [
  { title: 'Cantidad', width: 60, align: 'right' },
  { title: 'Descripción', width: CONTENT_WIDTH - 60 - 3 * 85, align: 'left' },
  { title: 'Precio', width: 85, align: 'right' },
  { title: 'ITBIS', width: 85, align: 'right' },
  { title: 'Valor', width: 85, align: 'right' },
] as const;
const CELL_PADDING = 4;
const LEGAL_TIP_LABEL = `Propina legal (${LEGAL_TIP_RATE}%)`;

/** The line's description, and under it what its own discount and surcharge take off and add. */
const descriptionOf = (line: PrintedLine) =>
  [
    `${line.exempt ? 'E  ' : ''}${line.name}`,
    line.discount === undefined ? undefined : `Descuento: -${formatAmount(line.discount)}`,
    line.surcharge === undefined ? undefined : `Recargo: +${formatAmount(line.surcharge)}`,
  ]
    .filter((text) => text !== undefined)
    .join('\n');

/**
 * What the line comes to in the document's other currency, under its description: the RI states
 * what the XML does ("Informe Técnico e-CF" §18; "Formato e-CF", note 73).
 */
function otherCurrencyOfLine(printed: PrintedDocument, index: number): string | undefined {
  const other = printed.otherCurrency;
  const line = other?.lines[index];
  if (!other || !line) return undefined;
  return [
    `${other.code}: precio ${formatAmount(line.unitPrice)}`,
    line.discount === undefined ? undefined : `descuento -${formatAmount(line.discount)}`,
    line.surcharge === undefined ? undefined : `recargo +${formatAmount(line.surcharge)}`,
    `valor ${formatAmount(line.amount)}`,
  ]
    .filter((text) => text !== undefined)
    .join(' · ');
}

const cells = (line: PrintedLine, other: string | undefined) => [
  line.quantity,
  [descriptionOf(line), other].filter((text) => text !== undefined).join('\n'),
  formatAmount(line.unitPrice),
  line.itbis === undefined ? '' : formatAmount(line.itbis),
  formatAmount(line.amount),
];

/** Renders `printed` as a PDF. */
export function renderPdf(printed: PrintedDocument): Promise<Buffer> {
  const pdf = new PDFDocument({
    size: 'LETTER',
    margin: 0,
    bufferPages: true,
    info: { Title: `${printed.typeName} ${printed.encf}`, Author: printed.issuer.razonSocial },
  });
  const chunks: Buffer[] = [];
  pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });

  /** Writes lines of text from (`x`, `y`) within `width`; returns the y below them. */
  const write = (
    x: number,
    y: number,
    width: number,
    lines: (readonly [text: string, bold?: boolean] | undefined)[],
    align: 'left' | 'right' = 'left',
  ) => {
    let bottom = y;
    for (const entry of lines) {
      if (!entry) continue;
      const [text, bold] = entry;
      pdf.font(bold ? BOLD : FONT).fontSize(bold ? 11 : 9);
      pdf.text(text, x, bottom, { width, align });
      bottom = pdf.y + 2;
    }
    return bottom;
  };

  // Top right: the document.
  const boxWidth = 230;
  const boxX = PAGE.width - MARGIN - boxWidth;
  const { sequenceExpiresOn, reference } = printed;
  const documentBottom = write(
    boxX,
    MARGIN,
    boxWidth,
    [
      [printed.typeName, true],
      [`e-NCF: ${printed.encf}`, true],
      sequenceExpiresOn ? [`Fecha de vencimiento: ${sequenceExpiresOn}`] : undefined,
      reference ? [`NCF modificado: ${reference.ncf}`] : undefined,
      reference ? [`Código de modificación: ${reference.modification}`] : undefined,
      printed.contingencyLegend ? [printed.contingencyLegend, true] : undefined,
    ],
    'right',
  );

  // Top left: the issuer, then the customer.
  const { issuer, buyer } = printed;
  const issuerWidth = boxX - MARGIN - 20;
  let y = write(MARGIN, MARGIN, issuerWidth, [
    issuer.tradeName ? [issuer.tradeName, true] : undefined,
    [issuer.razonSocial, !issuer.tradeName],
    [`RNC: ${issuer.rnc}`],
    [issuer.address],
    [`Fecha de emisión: ${printed.issuedOn}`],
  ]);
  if (buyer) {
    y = write(MARGIN, y + 10, issuerWidth, [
      ['Cliente', true],
      buyer.razonSocial ? [`Razón social: ${buyer.razonSocial}`] : undefined,
      buyer.rnc ? [`RNC: ${buyer.rnc}`] : undefined,
      buyer.foreignId ? [`Identificación: ${buyer.foreignId}`] : undefined,
    ]);
  }
  y = Math.max(y, documentBottom) + 16;

  // The lines, continuing on a new page (with the table's header again) when they overflow.
  const useRowFont = (bold: boolean) => pdf.font(bold ? BOLD : FONT).fontSize(9);
  const row = (values: readonly string[], bold: boolean) => {
    useRowFont(bold);
    const height =
      Math.max(
        ...values.map((value, index) =>
          pdf.heightOfString(value, { width: COLUMNS[index]!.width - 2 * CELL_PADDING }),
        ),
      ) +
      2 * CELL_PADDING;
    if (y + height > CONTENT_BOTTOM) {
      pdf.addPage();
      y = MARGIN;
      if (!bold)
        row(
          COLUMNS.map((column) => column.title),
          true,
        );
      // The header may have changed the font.
      useRowFont(bold);
    }
    let x = MARGIN;
    values.forEach((value, index) => {
      const column = COLUMNS[index]!;
      pdf.text(value, x + CELL_PADDING, y + CELL_PADDING, {
        width: column.width - 2 * CELL_PADDING,
        align: column.align,
      });
      x += column.width;
    });
    y += height;
    pdf
      .moveTo(MARGIN, y)
      .lineTo(PAGE.width - MARGIN, y)
      .lineWidth(bold ? 1 : 0.5)
      .stroke('#999999');
  };
  row(
    COLUMNS.map((column) => column.title),
    true,
  );
  printed.lines.forEach((line, index) =>
    row(cells(line, otherCurrencyOfLine(printed, index)), false),
  );

  // The totals, right-aligned under the lines: in pesos and, when the document states another
  // currency, in it too.
  const { totals, otherCurrency } = printed;
  const other = otherCurrency?.totals;
  type TotalRow = [label: string, amount: string | undefined, other?: string | undefined];
  const candidates: TotalRow[] = [
    ...printed.adjustments.map(({ kind, description, amount }, index): TotalRow => [
      `${kind === 'discount' ? 'Descuento' : 'Cargo'}: ${description}`,
      amount,
      otherCurrency?.adjustments[index]?.amount,
    ]),
    ['Subtotal gravado', totals.taxed, other?.taxed],
    ['Subtotal exento', totals.exempt, other?.exempt],
    ['Total ITBIS', totals.itbis, other?.itbis],
    [LEGAL_TIP_LABEL, totals.legalTip, other?.legalTip],
    ['Total', totals.total, other?.total],
    ['ITBIS retenido', totals.itbisWithheld],
    ['ISR retenido', totals.isrWithheld],
  ];
  const totalRows = candidates.filter((entry): entry is TotalRow & [string, string] => !!entry[1]);
  const notes = [
    printed.pricesIncludeTax ? 'Precios con ITBIS incluido.' : undefined,
    otherCurrency
      ? `Otra moneda: ${otherCurrency.code}. Tasa de cambio: ${otherCurrency.rate} DOP.`
      : undefined,
  ].filter((note) => note !== undefined);
  const amountWidth = 90;
  const labelWidth = 150;
  const columns = otherCurrency ? 2 : 1;
  const labelX = PAGE.width - MARGIN - labelWidth - columns * amountWidth;
  const useTotalFont = (label: string) =>
    pdf.font(label === 'Total' ? BOLD : FONT).fontSize(label === 'Total' ? 11 : 9);
  /** A row is as tall as its label, which a long adjustment description wraps. */
  const heightOfTotal = (label: string) => {
    useTotalFont(label);
    return Math.max(14, pdf.heightOfString(label, { width: labelWidth }) + 2);
  };
  const headingHeight = otherCurrency ? 14 : 0;
  const totalsHeight =
    headingHeight +
    totalRows.reduce((height, [label]) => height + heightOfTotal(label), 0) +
    8 +
    notes.length * 14;
  if (y + totalsHeight > CONTENT_BOTTOM) {
    pdf.addPage();
    y = MARGIN;
  }
  y += 8;
  for (const note of notes) {
    pdf.font(FONT).fontSize(8).text(note, MARGIN, y, { width: CONTENT_WIDTH });
    y += 14;
  }
  const amountAt = (column: number, text: string) =>
    pdf.text(text, labelX + labelWidth + column * amountWidth, y, {
      width: amountWidth,
      align: 'right',
    });
  if (otherCurrency) {
    pdf.font(BOLD).fontSize(9);
    amountAt(0, 'DOP');
    amountAt(1, otherCurrency.code);
    y += headingHeight;
  }
  for (const [label, amount, otherAmount] of totalRows) {
    const height = heightOfTotal(label);
    pdf.text(label, labelX, y, { width: labelWidth });
    amountAt(0, formatAmount(amount));
    if (otherAmount !== undefined) amountAt(1, formatAmount(otherAmount));
    y += height;
  }

  // Bottom left of every page: the QR code, its security code and the signing time.
  const qr = timbreQr(printed.timbreUrl);
  const moduleSize = QR_LAYOUT.size / qr.modules.size;
  const pages = pdf.bufferedPageRange();
  for (let page = pages.start; page < pages.start + pages.count; page++) {
    pdf.switchToPage(page);
    for (let row = 0; row < qr.modules.size; row++) {
      for (let column = 0; column < qr.modules.size; column++) {
        if (qr.modules.get(row, column)) {
          pdf
            .rect(
              QR_LAYOUT.edge + column * moduleSize,
              QR_TOP + row * moduleSize,
              moduleSize,
              moduleSize,
            )
            .fill('#000000');
        }
      }
    }
    const textX = QR_LAYOUT.edge;
    const textY = QR_TOP + QR_LAYOUT.size + QR_LAYOUT.clearance;
    pdf.font(FONT).fontSize(8).fillColor('#000000');
    pdf.text(`Código de seguridad: ${printed.securityCode}`, textX, textY, { lineBreak: false });
    pdf.text(`Fecha de firma digital: ${printed.signedAt}`, textX, textY + 10, {
      lineBreak: false,
    });
    if (pages.count > 1) {
      pdf.text(`Página ${page - pages.start + 1} de ${pages.count}`, MARGIN, textY + 10, {
        width: CONTENT_WIDTH,
        align: 'right',
        lineBreak: false,
      });
    }
  }

  pdf.end();
  return done;
}
