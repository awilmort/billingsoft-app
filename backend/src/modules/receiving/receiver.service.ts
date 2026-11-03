import type { ApprovalDecision } from '@billingsoft/shared';
import Big from 'big.js';
import { mongo, type Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import type { WebhookEmitter } from '../webhooks/webhooks.service';
import { runWithTenant } from '../../tenancy/tenantContext';
import type { CertificateCustody } from '../certificates/certificateCustody';
import { signXml, verifiedSigner, type DigestSigner } from '../dgii/xmlSignature';
import { EcfDocument } from '../documents/ecfDocument.model';
import { retainUntil } from '../documents/retention';
import { securityCode } from '../ecf/rfce';
import { SetDocument } from '../certification/certification.model';
import { Organization } from '../organizations/organization.model';
import { buildArecf, type NotReceivedReason } from './arecf';
import { BuyerApproval } from './buyerApproval.model';
import { parsePeerXml, PeerXmlError, readAcecf, readEcfIdentity, readReceivedEcf } from './peerXml';
import { ReceivedDocument } from './receivedDocument.model';

/**
 * The peer receiver (implementation plan 7.1; BILLINGSOFT_ARCHITECTURE.md §3.4, §4.2): what
 * happens to the documents other taxpayers send to BillingSoft's `fe/recepcion` and
 * `fe/aprobacioncomercial` URLs, which every Organization registers in DGII's directory. Each
 * document names the Organization it concerns by RNC; only once that is an active Organization does
 * anything happen, inside its tenant context. Nothing answered to a sender reveals more about which
 * taxpayers are BillingSoft's clients than DGII's public directory does.
 */

/** Who signs acknowledgments, in the signing log. */
const ACTOR = 'system:peer-receiver';

/**
 * The receiver's answer to an e-CF: an acknowledgment (ARECF, signed by the buyer) saying it was
 * received or why not — or, when there is no buyer here to answer for it, a refusal.
 */
export type ReceiptAnswer =
  | { outcome: 'acknowledged'; received: boolean; arecf: string }
  | { outcome: 'refused'; message: string };

/** The receiver's answer to a commercial approval: recorded, or refused and why. */
export type ApprovalAnswer = { outcome: 'recorded' } | { outcome: 'refused'; message: string };

/** The same refusal for an RNC that is not a client as for one that is not active. */
const NOT_HERE = 'Este servicio no recibe documentos para ese RNC.';
const ALREADY_DECIDED = 'El comprador ya decidió sobre este e-CF.';

function isDuplicateKey(err: unknown): boolean {
  return err instanceof mongo.MongoServerError && err.code === 11000;
}

/** The active Organization whose RNC is `rnc`, if any. */
async function activeOrganizationId(rnc: string): Promise<Types.ObjectId | undefined> {
  const organization = await Organization.exists({ rnc, isActive: true });
  return organization?._id;
}

export interface PeerReceiverDependencies {
  custody: CertificateCustody;
  logger: Logger;
  now: () => Date;
  /** Tells the Organization's webhook about each document received. */
  events?: WebhookEmitter;
}

export function createPeerReceiver({ custody, logger, now, events }: PeerReceiverDependencies) {
  const signerFor =
    (organizationId: Types.ObjectId, documentRef: string): DigestSigner =>
    (digest) =>
      custody.sign({ organizationId, digest, documentRef, actor: ACTOR });

  /**
   * Receives an e-CF issued to an Organization and answers its signed ARECF: received when it is
   * in DGII's format, its signature verifies and it was not received before — and then it is
   * stored — or not received and why. Throws `SigningRefusedError` when the Organization cannot sign
   * an acknowledgment now (it has no valid certificate); nothing is stored then, so the issuer can
   * send it again.
   */
  async function receiveEcf(xml: string): Promise<ReceiptAnswer> {
    let root;
    try {
      root = parsePeerXml(xml, 'ECF');
    } catch (err) {
      if (err instanceof PeerXmlError) return { outcome: 'refused', message: err.message };
      throw err;
    }
    const identity = readEcfIdentity(root);
    if (!identity) {
      return {
        outcome: 'refused',
        message: 'El e-CF no identifica a su emisor, a su comprador o su e-NCF.',
      };
    }
    const organizationId = await activeOrganizationId(identity.buyerRnc);
    if (!organizationId) {
      logger.info({ audit: 'peer_receipt_refused', ...identity }, 'e-CF for no Organization');
      return { outcome: 'refused', message: NOT_HERE };
    }

    return runWithTenant(organizationId, async () => {
      const at = now();
      const acknowledge = (notReceived?: NotReceivedReason) =>
        signXml(
          buildArecf({ identity, notReceived, at }),
          signerFor(organizationId, `ARECF ${identity.issuerRnc} ${identity.encf}`),
        );
      const notReceived = async (reason: NotReceivedReason): Promise<ReceiptAnswer> => {
        logger.info(
          { audit: 'peer_receipt_not_received', organizationId: String(organizationId), reason },
          'e-CF not received',
        );
        return { outcome: 'acknowledged', received: false, arecf: await acknowledge(reason) };
      };

      let ecf;
      try {
        ecf = readReceivedEcf(root);
      } catch (err) {
        if (err instanceof PeerXmlError) return notReceived('specification');
        throw err;
      }
      if (!verifiedSigner(xml)) return notReceived('signature');
      if (await ReceivedDocument.exists({ issuerRnc: ecf.issuerRnc, encf: ecf.encf })) {
        return notReceived('duplicate');
      }

      const arecf = await acknowledge();
      try {
        await ReceivedDocument.create({
          documentType: ecf.type,
          encf: ecf.encf,
          issuerRnc: ecf.issuerRnc,
          issuerName: ecf.issuerName,
          issuedOn: ecf.issuedOn,
          total: ecf.total,
          itbisTotal: ecf.itbisTotal,
          referencedNcf: ecf.referencedNcf,
          securityCode: securityCode(xml),
          fileName: `${ecf.issuerRnc}${ecf.encf}.xml`,
          xml,
          acknowledgmentXml: arecf,
          receivedAt: at,
          retainUntil: retainUntil(ecf.issuedOn),
        });
      } catch (err) {
        // The same document, arriving twice at once: the second is the duplicate.
        if (isDuplicateKey(err)) return notReceived('duplicate');
        throw err;
      }
      await events?.emit('document.received', {
        type: ecf.type,
        encf: ecf.encf,
        issuerRnc: ecf.issuerRnc,
        issuerName: ecf.issuerName,
        issuedOn: ecf.issuedOn,
        total: String(ecf.total),
      });
      logger.info(
        {
          audit: 'peer_receipt_received',
          organizationId: String(organizationId),
          issuerRnc: ecf.issuerRnc,
          encf: ecf.encf,
        },
        'e-CF received',
      );
      return { outcome: 'acknowledged', received: true, arecf };
    });
  }

  /**
   * The answer to `decision` when the buyer already decided on `documentId`: recorded when it is the
   * same decision sent again, refused otherwise. Null when the buyer has not decided yet.
   */
  async function earlierDecision(
    documentId: Types.ObjectId,
    decision: ApprovalDecision,
  ): Promise<ApprovalAnswer | null> {
    const decided = await BuyerApproval.findOne({ documentId }, { decision: 1 });
    if (!decided) return null;
    return decided.decision === decision
      ? { outcome: 'recorded' }
      : { outcome: 'refused', message: ALREADY_DECIDED };
  }

  /**
   * The e-CF of DGII's certification tests (the data set of step 2) with this e-NCF, as the
   * Organization sent it. The wizard keeps them apart from issued documents, since they have no
   * fiscal effect, but DGII's test of receiving approvals approves them. Null when there is none,
   * or it names no buyer (nobody could approve it).
   */
  async function testEcf(encf: string) {
    const sent = await SetDocument.findOne({ kind: 'ecf', key: encf }, { xml: 1 });
    if (!sent) return null;
    try {
      return readReceivedEcf(parsePeerXml(sent.xml, 'ECF'));
    } catch (err) {
      if (err instanceof PeerXmlError) return null;
      throw err;
    }
  }

  /** Why an ACECF does not match the document it names, or null when it does. */
  function mismatch(
    acecf: { buyerRnc: string; issuedOn: string; total: string },
    document: { buyerRnc?: string | null; issuedOn: string; total: { toString(): string } },
  ): string | null {
    if (acecf.buyerRnc !== document.buyerRnc) {
      return 'El RNC del comprador no coincide con el del e-CF.';
    }
    if (acecf.issuedOn !== document.issuedOn) {
      return 'La fecha de emisión no coincide con la del e-CF.';
    }
    if (!new Big(acecf.total).eq(document.total.toString())) {
      return 'El monto total no coincide con el del e-CF.';
    }
    return null;
  }

  /**
   * Receives a buyer's commercial approval (ACECF) of a document an Organization issued, and
   * records it on that document: once in DGII's format, signed, and matching the document's buyer,
   * date and total. A buyer decides once; the same decision sent again is answered as recorded.
   * An approval of one of DGII's certification test e-CFs is checked the same way and answered, but
   * not kept.
   */
  async function receiveApproval(xml: string): Promise<ApprovalAnswer> {
    let acecf;
    try {
      acecf = readAcecf(parsePeerXml(xml, 'ACECF'));
    } catch (err) {
      if (err instanceof PeerXmlError) return { outcome: 'refused', message: err.message };
      throw err;
    }
    // A refusal says nothing to a person reading the logs but its status, so the log says why and
    // which document it was about.
    const refuse = (message: string): ApprovalAnswer => {
      logger.info(
        {
          audit: 'peer_approval_refused',
          issuerRnc: acecf.issuerRnc,
          buyerRnc: acecf.buyerRnc,
          encf: acecf.encf,
          reason: message,
        },
        'Commercial approval refused',
      );
      return { outcome: 'refused', message };
    };
    if (!verifiedSigner(xml)) return refuse('La firma de la aprobación comercial no es válida.');
    const organizationId = await activeOrganizationId(acecf.issuerRnc);
    if (!organizationId) return refuse(NOT_HERE);

    return runWithTenant(organizationId, async (): Promise<ApprovalAnswer> => {
      const document = await EcfDocument.findOne({ encf: acecf.encf });
      const named = document ?? (await testEcf(acecf.encf));
      if (!named) return refuse('Factura no encontrada para esta aprobación comercial.');
      const problem = mismatch(acecf, named);
      if (problem) return refuse(problem);
      if (!document) {
        logger.info(
          { audit: 'peer_approval_of_test_ecf', organizationId: String(organizationId) },
          'Commercial approval of a certification test e-CF answered',
        );
        return { outcome: 'recorded' };
      }

      const earlier = await earlierDecision(document._id, acecf.decision);
      if (earlier?.outcome === 'refused') return refuse(earlier.message);
      if (earlier) return earlier;
      try {
        await BuyerApproval.create({
          documentId: document._id,
          encf: acecf.encf,
          buyerRnc: acecf.buyerRnc,
          decision: acecf.decision,
          reason: acecf.reason,
          decidedAt: acecf.decidedAt,
          xml,
          receivedAt: now(),
          retainUntil: document.retainUntil,
        });
      } catch (err) {
        // Two sendings at once: the first one recorded is the decision.
        if (!isDuplicateKey(err)) throw err;
        const first = (await earlierDecision(document._id, acecf.decision))!;
        return first.outcome === 'refused' ? refuse(first.message) : first;
      }
      logger.info(
        {
          audit: 'buyer_approval_received',
          organizationId: String(organizationId),
          encf: acecf.encf,
          decision: acecf.decision,
        },
        'Commercial approval received',
      );
      return { outcome: 'recorded' };
    });
  }

  return { receiveEcf, receiveApproval };
}

export type PeerReceiver = ReturnType<typeof createPeerReceiver>;
