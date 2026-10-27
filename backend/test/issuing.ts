import { ECF_TYPE_RULES, ECF_TYPES, type EcfType } from '@billingsoft/shared';
import type { Types } from 'mongoose';
import type { Logger } from '../src/lib/logger';
import type { CertificateCustody } from '../src/modules/certificates/certificateCustody';
import { createIssuing, type DocumentDraft } from '../src/modules/documents/issuing.service';
import type { EcfInvoiceLine } from '../src/modules/ecf/ecfInvoice';
import { createEcfSigning } from '../src/modules/ecf/ecfSigning';
import { createSequences } from '../src/modules/sequences/sequences.service';
import { runWithTenant } from '../src/tenancy/tenantContext';
import { sampleDraft, SINGLE_LINE } from './ecfInvoices';

/** The services that issue documents, as the API composes them. */
export function issuingServices(custody: CertificateCustody, logger: Logger, now: () => Date) {
  const sequences = createSequences({ logger, now });
  const ecfSigning = createEcfSigning({ custody, now });
  const issuing = createIssuing({ sequences, ecfSigning, logger, now });
  return { sequences, ecfSigning, issuing };
}

/** Records a range of `size` numbers of every type (valid through 2027, where ranges expire). */
export function recordRanges(
  sequences: ReturnType<typeof createSequences>,
  organizationId: Types.ObjectId,
  size = 1_000,
) {
  return runWithTenant(organizationId, async () => {
    for (const documentType of ECF_TYPES) {
      await sequences.record({
        documentType,
        rangeStart: 1,
        rangeEnd: size,
        expiresOn: ECF_TYPE_RULES[documentType].sequenceExpires ? '2027-12-31' : undefined,
      });
    }
  });
}

/** The sample draft of `type` issued by `rnc`, with `lines` when given. */
export function draftFor(rnc: string, type: EcfType, lines?: EcfInvoiceLine[]): DocumentDraft {
  const draft = sampleDraft(type, lines);
  return { ...draft, issuer: { ...draft.issuer, rnc } };
}

/** A line whose total, with 18% ITBIS, is `total`. */
export const lineTotalling = (total: number): EcfInvoiceLine[] => [
  { ...SINGLE_LINE[0]!, unitPrice: (total / 1.18).toFixed(2) },
];
