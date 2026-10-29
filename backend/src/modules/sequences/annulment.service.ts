import type { DgiiEnvironment, EcfType } from '@billingsoft/shared';
import mongoose, { type ClientSession, type Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import type { CertificateCustody } from '../certificates/certificateCustody';
import type { AnnulmentResponse, DgiiClient } from '../dgii/dgiiClient';
import { signXml } from '../dgii/xmlSignature';
import { EcfDocument } from '../documents/ecfDocument.model';
import { Organization } from '../organizations/organization.model';
import {
  buildAnecf,
  MAX_ANECF_LINES,
  MAX_ANECF_RANGES_PER_LINE,
  rangeSize,
  type AnecfLine,
  type NumberRange,
} from './anecf';
import { Sequence } from './sequence.model';
import { SequenceAnnulment } from './sequenceAnnulment.model';
import { encfOf } from './sequences.service';

/**
 * e-NCF cancellation (implementation plan 4.2; BILLINGSOFT_ARCHITECTURE.md §3.6): sends DGII a
 * signed ANECF for numbers that may be cancelled, which DGII's "Formato Anulación de e-NCF" limits
 * to numbers never used and documents signed but never sent (to DGII or the buyer). A document that
 * was sent is voided with a credit note (type 34) instead, so it is refused here, before DGII is
 * asked.
 *
 * The numbers are reserved before DGII is asked, in one transaction: unsent documents become
 * `annulled` (they can no longer be submitted) and never-allocated numbers are added to their
 * range's `annulled` list (allocation skips them). If DGII refuses, the reservation is released.
 */

export interface AnnulmentRange extends NumberRange {
  documentType: EcfType;
}

export interface AnnulRequest {
  ranges: AnnulmentRange[];
  /** Who or what asks: `user:<id>`, `apiClient:<id>` or `system:<job name>`. */
  actor: string;
}

/** The cancellation was refused before reaching DGII; `problems` say why, range by range. */
export class AnnulmentRefusedError extends Error {
  constructor(readonly problems: string[]) {
    super(`Cannot cancel these e-NCFs: ${problems.join('; ')}`);
    this.name = 'AnnulmentRefusedError';
  }
}

/** What was set aside for a cancellation, to release it if DGII refuses. */
interface Reservation {
  documentIds: Types.ObjectId[];
  skipped: { sequenceId: Types.ObjectId; from: number; to: number }[];
}

const overlaps = (a: NumberRange, b: NumberRange) => a.from <= b.to && b.from <= a.to;

const describe = ({ documentType, from, to }: AnnulmentRange) =>
  from === to
    ? encfOf(documentType, from)
    : `${encfOf(documentType, from)}–${encfOf(documentType, to)}`;

/**
 * Whether DGII's answer confirms every number cancelled. DGII documents its messages, not its
 * codes: "Las secuencias fueron anuladas correctamente" alone confirms; an exception ("Con
 * excepción de…", "No fue posible anular…") or anything else is left for a person to check.
 */
function confirmsAll({ messages }: AnnulmentResponse): boolean {
  const text = messages.join(' ').toLowerCase();
  return (
    text.includes('anuladas correctamente') &&
    !text.includes('excepción') &&
    !text.includes('no fue posible')
  );
}

/** Groups ranges into ANECF lines, one per document type, each sorted. */
function linesOf(ranges: AnnulmentRange[]): AnecfLine[] {
  const byType = new Map<EcfType, NumberRange[]>();
  for (const { documentType, from, to } of ranges) {
    byType.set(documentType, [...(byType.get(documentType) ?? []), { from, to }]);
  }
  return [...byType].map(([documentType, typeRanges]) => ({
    documentType,
    ranges: typeRanges.sort((a, b) => a.from - b.from),
  }));
}

/** Problems with the request as such, before looking at any range. */
function shapeProblems(ranges: AnnulmentRange[]): string[] {
  const problems: string[] = [];
  if (ranges.length === 0) problems.push('no range given');
  for (const range of ranges) {
    if (!Number.isInteger(range.from) || !Number.isInteger(range.to) || range.from < 1) {
      problems.push(`${range.from}–${range.to} is not a range of e-NCF numbers`);
    } else if (range.from > range.to) {
      problems.push(`${describe(range)} ends before it starts`);
    }
  }
  const lines = linesOf(ranges);
  if (lines.length > MAX_ANECF_LINES) {
    problems.push(`at most ${MAX_ANECF_LINES} document types per cancellation`);
  }
  for (const line of lines) {
    if (line.ranges.length > MAX_ANECF_RANGES_PER_LINE) {
      problems.push(`at most ${MAX_ANECF_RANGES_PER_LINE} ranges per document type`);
    }
    line.ranges.slice(1).forEach((range, i) => {
      if (overlaps(range, line.ranges[i]!)) {
        problems.push(`${describe({ ...range, documentType: line.documentType })} is given twice`);
      }
    });
  }
  return problems;
}

export interface AnnulmentsDependencies {
  /** DGII's services of an environment: ranges are cancelled where the Organization is. */
  clients: (environment: DgiiEnvironment) => Pick<DgiiClient, 'annulRanges'>;
  custody: Pick<CertificateCustody, 'sign'>;
  logger: Logger;
  now: () => Date;
}

export function createAnnulments({ clients, custody, logger, now }: AnnulmentsDependencies) {
  /** Checks every range and, if all may be cancelled, reserves them; else throws, reserving none. */
  async function reserve(
    ranges: AnnulmentRange[],
    environment: DgiiEnvironment,
    session: ClientSession,
  ): Promise<Reservation> {
    const problems: string[] = [];
    const reservation: Reservation = { documentIds: [], skipped: [] };

    for (const range of ranges) {
      const { documentType, from, to } = range;
      const sequence = await Sequence.findOne({
        environment,
        documentType,
        rangeStart: { $lte: from },
        rangeEnd: { $gte: to },
      }).session(session);
      if (!sequence) {
        problems.push(`${describe(range)} is not within one range authorized to this Organization`);
        continue;
      }
      if (sequence.annulled.some((annulled) => overlaps(annulled, range))) {
        problems.push(`${describe(range)} includes numbers already cancelled`);
        continue;
      }

      // Numbers already handed out: each must be a document signed but never sent.
      const lastAllocated = Math.min(to, sequence.next - 1);
      if (from <= lastAllocated) {
        const documents = await EcfDocument.find(
          {
            documentType,
            encf: { $gte: encfOf(documentType, from), $lte: encfOf(documentType, lastAllocated) },
          },
          { status: 1, encf: 1 },
        ).session(session);
        const unsent = documents.filter((document) => document.status === 'signed');
        if (unsent.length !== rangeSize({ from, to: lastAllocated })) {
          const sent = documents.filter((document) => document.status !== 'signed');
          problems.push(
            `${describe(range)} includes documents already sent to DGII or cancelled` +
              (sent.length > 0 ? ` (${sent.map((d) => d.encf).join(', ')})` : '') +
              ': a sent document is voided with a credit note',
          );
          continue;
        }
        reservation.documentIds.push(...unsent.map((document) => document._id));
      }

      const firstUnallocated = Math.max(from, sequence.next);
      if (firstUnallocated <= to) {
        reservation.skipped.push({ sequenceId: sequence._id, from: firstUnallocated, to });
      }
    }
    if (problems.length > 0) throw new AnnulmentRefusedError(problems);

    const annulled = await EcfDocument.updateMany(
      { _id: { $in: reservation.documentIds }, status: 'signed' },
      { $set: { status: 'annulled', statusChangedAt: now() } },
      { session },
    );
    if (annulled.modifiedCount !== reservation.documentIds.length) {
      throw new AnnulmentRefusedError(['a document was sent meanwhile; try again']);
    }
    for (const { sequenceId, from, to } of reservation.skipped) {
      // Only while none of these numbers has been handed out meanwhile.
      const pushed = await Sequence.updateOne(
        { _id: sequenceId, next: { $lte: from } },
        { $push: { annulled: { from, to } } },
        { session },
      );
      if (pushed.modifiedCount !== 1) {
        throw new AnnulmentRefusedError(['numbers were handed out meanwhile; try again']);
      }
    }
    return reservation;
  }

  /** Undoes a reservation DGII refused. Numbers skipped meanwhile stay unused, to cancel again. */
  async function release({ documentIds, skipped }: Reservation): Promise<void> {
    await mongoose.connection.transaction(async (session) => {
      await EcfDocument.updateMany(
        { _id: { $in: documentIds }, status: 'annulled' },
        { $set: { status: 'signed', statusChangedAt: now() } },
        { session },
      );
      for (const { sequenceId, from, to } of skipped) {
        await Sequence.updateOne(
          { _id: sequenceId },
          { $pull: { annulled: { from, to } } },
          { session },
        );
      }
    });
  }

  /**
   * Cancels the current tenant's `ranges` at DGII and records it. Throws `AnnulmentRefusedError`
   * when a range may not be cancelled (nothing is sent to DGII then), and `DgiiRequestError` when
   * DGII refuses (the numbers are released).
   */
  async function annul({ ranges, actor }: AnnulRequest) {
    const organizationId = currentOrganizationId('Cancelling e-NCFs');
    const problems = shapeProblems(ranges);
    if (problems.length > 0) throw new AnnulmentRefusedError(problems);

    const organization = await Organization.findById(organizationId).select('rnc ambiente');
    if (!organization) throw new Error(`Organization ${String(organizationId)} does not exist`);
    const reservation = await mongoose.connection.transaction((session) =>
      reserve(ranges, organization.ambiente, session),
    );

    const at = now();
    const lines = linesOf(ranges);
    const count = ranges.reduce((sum, range) => sum + rangeSize(range), 0);
    const fileName = `${organization.rnc}ANECF${at.toISOString().replace(/\D/g, '').slice(0, 14)}.xml`;
    let xml: string;
    let response: AnnulmentResponse;
    try {
      xml = await signXml(buildAnecf({ issuerRnc: organization.rnc, lines, at }), (digest) =>
        custody.sign({ organizationId, digest, documentRef: `ANECF ${count} e-NCF`, actor }),
      );
      response = await clients(organization.ambiente).annulRanges(fileName, xml);
    } catch (err) {
      await release(reservation);
      throw err;
    }

    const outcome = confirmsAll(response) ? 'annulled' : 'needs_review';
    const logFields = {
      audit: 'encf_annulled',
      organizationId: String(organizationId),
      ranges: ranges.map(describe),
      outcome,
    };
    if (outcome === 'annulled') {
      logger.info(logFields, 'e-NCFs cancelled at DGII');
    } else {
      logger.error(
        { ...logFields, dgiiMessages: response.messages },
        'DGII did not confirm the whole cancellation; check it with DGII',
      );
    }
    return SequenceAnnulment.create({
      environment: organization.ambiente,
      ranges,
      count,
      fileName,
      xml,
      dgiiResponse: response,
      outcome,
      annulledBy: actor,
    });
  }

  return { annul };
}

export type Annulments = ReturnType<typeof createAnnulments>;
