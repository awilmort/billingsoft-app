import { DOMImplementation } from '@xmldom/xmldom';
import { serializeElement, XML_DECLARATION } from '../dgii/xmlWriter';
import { dgiiDateTime, elementBuilder } from '../ecf/ecfXml';
import type { EcfIdentity } from './peerXml';

/**
 * Why an e-CF was not received (`CodigoMotivoNoRecibido`, DGII's `ARECF v1.0.xsd`): it does not
 * follow DGII's format, its signature does not verify, it was received before, or it is not
 * addressed to this buyer.
 */
export const NOT_RECEIVED_REASONS = {
  specification: 1,
  signature: 2,
  duplicate: 3,
  wrongBuyer: 4,
} as const;

export type NotReceivedReason = keyof typeof NOT_RECEIVED_REASONS;

/**
 * The unsigned acknowledgment (ARECF, implementation plan 7.1) a buyer answers an e-CF with: `0`
 * received, or `1` not received and why. It only says whether the document arrived, not whether
 * the buyer agrees with it (that is the commercial approval). Named like the e-CF it answers.
 */
export function buildArecf({
  identity,
  notReceived,
  at,
}: {
  identity: EcfIdentity;
  notReceived?: NotReceivedReason;
  at: Date;
}): string {
  const document = new DOMImplementation().createDocument(null, 'ARECF', null);
  const { node, leaf, required } = elementBuilder(document);
  document.documentElement!.appendChild(
    required(
      node(
        'DetalleAcusedeRecibo',
        leaf('Version', '1.0'),
        leaf('RNCEmisor', identity.issuerRnc),
        leaf('RNCComprador', identity.buyerRnc),
        leaf('eNCF', identity.encf),
        leaf('Estado', notReceived ? 1 : 0),
        leaf('CodigoMotivoNoRecibido', notReceived && NOT_RECEIVED_REASONS[notReceived]),
        leaf('FechaHoraAcuseRecibo', dgiiDateTime(at)),
      ),
      'DetalleAcusedeRecibo',
    ),
  );
  return XML_DECLARATION + serializeElement(document.documentElement!);
}
