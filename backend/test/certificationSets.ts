import type { EcfType } from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { SetDocument } from '../src/modules/certification/certification.model';
import type { SheetRow } from '../src/modules/certification/workbook';
import { generateEcfXml } from '../src/modules/ecf/ecfXml';
import { runWithTenant } from '../src/tenancy/tenantContext';
import { unsignedInvoice } from './ecfInvoices';
import { lineTotalling } from './issuing';

/**
 * Small versions of DGII's test data sets, in the shape DGII gives them (ECF and RFCE sheets; an
 * approvals sheet), for the issuer `rnc`: a type 31, and a consumer invoice under DOP 250,000 with
 * its summary.
 */

/** What an e-CF and its summary both say of who issued it and to whom. */
const parties = (rnc: string): SheetRow => ({
  RNCEmisor: rnc,
  RazonSocialEmisor: 'EMPRESA DE PRUEBA SRL',
  FechaEmision: '01-04-2020',
  RNCComprador: '131880681',
  RazonSocialComprador: 'DOCUMENTOS ELECTRONICOS DE 03',
});

const line = (amount: string): SheetRow => ({
  'NumeroLinea[1]': '1',
  'IndicadorFacturacion[1]': '1',
  'NombreItem[1]': 'Silla',
  'IndicadorBienoServicio[1]': '1',
  'CantidadItem[1]': '1.00',
  'PrecioUnitarioItem[1]': amount,
  'MontoItem[1]': amount,
});

export const INVOICE_ENCF = 'E310000000001';
export const CONSUMER_ENCF = 'E320000000011';

export const invoiceRow = (rnc: string): SheetRow => ({
  CasoPrueba: `${rnc}${INVOICE_ENCF}`,
  Version: '1.0',
  TipoeCF: '31',
  ENCF: INVOICE_ENCF,
  FechaVencimientoSecuencia: '31-12-2028',
  TipoIngresos: '01',
  TipoPago: '1',
  ...parties(rnc),
  DireccionEmisor: 'Calle 1',
  MontoGravadoTotal: '6000.00',
  MontoGravadoI1: '6000.00',
  ITBIS1: '18',
  TotalITBIS: '1080.00',
  TotalITBIS1: '1080.00',
  MontoTotal: '7080.00',
  ...line('6000.00'),
});

export const consumerRow = (rnc: string): SheetRow => ({
  CasoPrueba: `${rnc}${CONSUMER_ENCF}`,
  Version: '1.0',
  TipoeCF: '32',
  ENCF: CONSUMER_ENCF,
  TipoIngresos: '01',
  TipoPago: '1',
  ...parties(rnc),
  DireccionEmisor: 'Calle 1',
  MontoGravadoTotal: '34000.00',
  MontoGravadoI1: '34000.00',
  ITBIS1: '18',
  TotalITBIS: '6120.00',
  TotalITBIS1: '6120.00',
  MontoTotal: '40120.00',
  ...line('34000.00'),
});

/** What DGII's RFCE sheet says of the consumer invoice. */
export const summaryRow = (rnc: string): SheetRow => ({
  CasoPrueba: `${rnc}${CONSUMER_ENCF}`,
  Version: '1.0',
  TipoeCF: '32',
  ENCF: CONSUMER_ENCF,
  TipoIngresos: '01',
  TipoPago: '1',
  ...parties(rnc),
  MontoGravadoTotal: '34000.00',
  MontoGravadoI1: '34000.00',
  TotalITBIS: '6120.00',
  TotalITBIS1: '6120.00',
  MontoTotal: '40120.00',
  CodigoSeguridadeCF: '#e',
});

export const dataSetSheets = (rnc: string) => ({
  ECF: [invoiceRow(rnc), consumerRow(rnc)],
  RFCE: [summaryRow(rnc)],
});

/** An approval of the invoice, the Organization being its buyer. */
export const approvalRow = (rnc: string): SheetRow => ({
  Version: '1.0',
  RNCEmisor: '131880681',
  eNCF: INVOICE_ENCF,
  FechaEmision: '01-04-2020',
  MontoTotal: '7080.00',
  RNCComprador: rnc,
  Estado: '1',
  DetalleMotivoRechazo: '#e',
  FechaHoraAprobacionComercial: '28-10-2026 20:00:00',
});

/**
 * Keeps, for `organizationId`, a data set as the wizard keeps it once imported, with what the
 * simulation is issued from: a document of each type but the notes, the consumer invoices being one
 * of DOP 250,000 or more and a small one whose summary was sent. They are the sample invoices,
 * unsigned: the simulation reads only what they say.
 */
export function keepSimulationDataSet(organizationId: Types.ObjectId) {
  const templates: { type: EcfType; kind: 'ecf' | 'consumer'; large?: boolean }[] = [
    ...(['31', '41', '43', '44', '45', '46', '47'] as const).map((type) => ({
      type,
      kind: 'ecf' as const,
    })),
    { type: '32', kind: 'ecf', large: true },
    { type: '32', kind: 'consumer' },
  ];
  return runWithTenant(organizationId, () =>
    SetDocument.insertMany(
      templates.map(({ type, kind, large }, index) => {
        const encf = `E${type}${String(index + 1).padStart(10, '0')}`;
        const invoice = unsignedInvoice(type, large ? lineTotalling(300_000) : undefined, { encf });
        return {
          set: 'data',
          key: encf,
          kind,
          type,
          fileName: `${encf}.xml`,
          xml: generateEcfXml({ ...invoice, signedAt: new Date('2026-10-28T12:00:00Z') }).xml,
          status: 'accepted',
        };
      }),
    ),
  );
}
