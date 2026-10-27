import type { ApprovalDecision } from '@billingsoft/shared';
import { DOMImplementation } from '@xmldom/xmldom';
import Big from 'big.js';
import { serializeElement, XML_DECLARATION } from '../dgii/xmlWriter';
import { dgiiDate, dgiiDateTime, elementBuilder } from '../ecf/ecfXml';

/** `Estado` of an ACECF: 1 the e-CF is accepted, 2 rejected. */
export const ACECF_STATES = { approved: 1, rejected: 2 } as const satisfies Record<
  ApprovalDecision,
  number
>;

export interface AcecfInput {
  /** The document decided on, as its issuer stated it. */
  issuerRnc: string;
  encf: string;
  /** `YYYY-MM-DD`. */
  issuedOn: string;
  total: string;
  buyerRnc: string;
  decision: ApprovalDecision;
  /** Why it is rejected: required with a rejection, never with an approval. */
  reason?: string;
  at: Date;
}

/**
 * The unsigned commercial approval (ACECF) a buyer sends the issuer and DGII about a document it
 * received (implementation plan 7.2; DGII's "Formato Aprobación Comercial" v1.0): whether it agrees
 * with the transaction, and why not. Named like the e-CF it decides on, by the buyer's RNC.
 */
export function buildAcecf({ reason, decision, at, ...document }: AcecfInput): string {
  if ((decision === 'rejected') !== (reason !== undefined)) {
    throw new Error('A rejection, and only a rejection, states its reason');
  }
  const xml = new DOMImplementation().createDocument(null, 'ACECF', null);
  const { node, leaf, required } = elementBuilder(xml);
  xml.documentElement!.appendChild(
    required(
      node(
        'DetalleAprobacionComercial',
        leaf('Version', '1.0'),
        leaf('RNCEmisor', document.issuerRnc),
        leaf('eNCF', document.encf),
        leaf('FechaEmision', dgiiDate(document.issuedOn)),
        leaf('MontoTotal', new Big(document.total).toFixed(2)),
        leaf('RNCComprador', document.buyerRnc),
        leaf('Estado', ACECF_STATES[decision]),
        leaf('DetalleMotivoRechazo', reason),
        leaf('FechaHoraAprobacionComercial', dgiiDateTime(at)),
      ),
      'DetalleAprobacionComercial',
    ),
  );
  return XML_DECLARATION + serializeElement(xml.documentElement!);
}
