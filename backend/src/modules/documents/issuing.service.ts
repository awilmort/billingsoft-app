import mongoose, { type Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { currentEnvironment } from '../organizations/environment';
import { parseEcfInvoice } from '../ecf/ecfInvoice';
import type { EcfSigning, UnsignedEcfInvoice } from '../ecf/ecfSigning';
import { ecfFacts, requiresSummary, securityCode } from '../ecf/rfce';
import type { Allocation, Sequences } from '../sequences/sequences.service';
import { EcfDocument, type EcfDocumentAttributes } from './ecfDocument.model';
import type { Entitlements } from '../subscriptions/entitlements.service';
import { checkReference } from './references';
import { retainUntil } from './retention';

/**
 * Issuing (implementation plans 4.1, 4.3, 5.1): turns an invoice of any type into a stored, signed
 * document, with its e-NCF from the Organization's authorized ranges. Allocation, signing and
 * storage commit together: a document that cannot be signed or stored consumes no number, and no
 * number is ever handed out twice. Before custody signs anything, the invoice is validated and what
 * it references checked against the Organization's documents (references.ts).
 */

/** An invoice ready to issue: everything but its e-NCF and that range's expiry, which issuing assigns. */
export type DocumentDraft = Omit<UnsignedEcfInvoice, 'encf' | 'sequenceExpiresOn'>;

export interface IssueRequest {
  draft: DocumentDraft;
  /** Who or what issues it: `user:<id>`, `apiClient:<id>` or `system:<job name>`. */
  actor: string;
  /** The customer it is issued to, when issued to one of the Organization's customers. */
  customerId?: Types.ObjectId;
  /** The integrator's own identifier for it, when it came through the API with one. */
  externalRef?: string;
}

export interface IssuingDependencies {
  sequences: Pick<Sequences, 'allocate' | 'reportLevel'>;
  ecfSigning: Pick<EcfSigning, 'sign' | 'signRfce'>;
  logger: Logger;
  now: () => Date;
  /** What an Organization may issue (its subscription and its transactions); none: anything. */
  entitlements?: Pick<Entitlements, 'claim'>;
}

export function createIssuing({
  sequences,
  ecfSigning,
  logger,
  now,
  entitlements,
}: IssuingDependencies) {
  /**
   * Issues `draft` for the current tenant and returns the stored document, `signed` and not yet
   * sent. A type 32 under DOP 250,000 is stored with its signed summary (RFCE), which is what DGII
   * receives. Throws `NoSequenceAvailableError`, `EcfInvoiceError` (an invalid invoice, or a
   * reference DGII would refuse) or custody's `SigningRefusedError`, in which case nothing is
   * stored and no number consumed.
   */
  async function issue({ draft, actor, customerId, externalRef }: IssueRequest) {
    const organizationId = currentOrganizationId('Issuing a document');
    const environment = await currentEnvironment();
    // Refused before a number is allocated; a transaction taken for it is given back if it fails.
    const claim = await entitlements?.claim(environment);
    let allocation: Allocation | undefined;

    let document;
    try {
      document = await mongoose.connection.transaction(async (session) => {
        allocation = await sequences.allocate(draft.type, session, environment);
        const invoice: UnsignedEcfInvoice = {
          ...draft,
          encf: allocation.encf,
          sequenceExpiresOn: allocation.sequence.expiresOn ?? undefined,
        };
        await checkReference(parseEcfInvoice({ ...invoice, signedAt: now() }), session);
        const signed = await ecfSigning.sign({ organizationId, invoice, actor });
        const facts = ecfFacts(signed.xml);
        const summary = requiresSummary(facts)
          ? await ecfSigning.signRfce({ organizationId, signedEcf: signed, actor })
          : undefined;

        const fields: Omit<EcfDocumentAttributes, 'organizationId' | 'createdAt' | 'updatedAt'> = {
          documentType: draft.type,
          environment,
          encf: allocation.encf,
          sequenceId: allocation.sequence._id,
          issuedOn: draft.issuedOn,
          buyerRnc: draft.buyer?.rnc,
          buyerForeignId: draft.buyer?.foreignId,
          buyerName: draft.buyer?.razonSocial,
          customerId,
          referencedNcf: draft.reference?.ncf,
          externalRef,
          ...(claim?.trial && { trial: true }),
          total: new mongoose.Types.Decimal128(facts.total.toFixed(2)),
          securityCode: securityCode(signed.xml),
          fileName: signed.fileName,
          xml: signed.xml,
          summaryXml: summary?.xml,
          status: 'signed',
          statusChangedAt: now(),
          retainUntil: retainUntil(draft.issuedOn),
          issuedBy: actor,
        };
        const [created] = await EcfDocument.create([fields], { session });
        return created!;
      });
    } catch (err) {
      await claim?.release();
      throw err;
    }
    await claim?.issued();

    logger.info(
      { organizationId: String(organizationId), encf: document.encf, issuedBy: actor },
      'Document issued',
    );
    sequences.reportLevel(allocation!);
    return document;
  }

  return { issue };
}

export type Issuing = ReturnType<typeof createIssuing>;
