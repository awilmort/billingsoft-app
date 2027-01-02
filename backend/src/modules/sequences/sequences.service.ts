import type { DgiiEnvironment, EcfType, SequenceHealth } from '@billingsoft/shared';
import type { ClientSession, HydratedDocument } from 'mongoose';
import type { Logger } from '../../lib/logger';
import type { WebhookEmitter } from '../webhooks/webhooks.service';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { currentEnvironment } from '../organizations/environment';
import { allocateSequenceNumber, SequenceUnavailableError } from './sequence.allocator';
import { Sequence, type SequenceAttributes } from './sequence.model';

/**
 * Sequence manager (implementation plan 4.1; BILLINGSOFT_ARCHITECTURE.md §3.6, §4.2): records the
 * e-NCF ranges DGII authorized an Organization, hands out the e-NCF of each new document from them
 * (sequence.allocator.ts), and warns when a range runs low.
 */

/** A range is low when this share of it remains: the warning comes once, as it crosses. */
export const LOW_SEQUENCE_SHARE = 0.1;

export type SequenceDocument = HydratedDocument<SequenceAttributes>;

/** The e-NCF `number` of `documentType`, as DGII writes it: `E`, the type, 10 digits. */
export const encfOf = (documentType: string, number: number) =>
  `E${documentType}${String(number).padStart(10, '0')}`;

/** A range cannot be recorded as given. */
export class SequenceRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SequenceRangeError';
  }
}

/** The Organization has no range left to number a document of `documentType` with. */
export class NoSequenceAvailableError extends Error {
  constructor(readonly documentType: string) {
    super(`No active, unexpired e-NCF range with numbers left for type ${documentType}`);
    this.name = 'NoSequenceAvailableError';
  }
}

/** How many numbers an Organization has left to issue one type with, across its usable ranges. */
export interface TypeSequenceHealth {
  documentType: EcfType;
  remaining: number;
  /** The soonest expiry among the usable ranges. */
  expiresOn?: string;
  health: SequenceHealth;
}

/**
 * Each type's numbers left across its usable ranges: `none` when nothing can number a document,
 * `low` at `LOW_SEQUENCE_SHARE` or less of what the usable ranges held. One reading for the
 * dashboard and for operations monitoring.
 */
export function healthByType(states: SequenceState[]): TypeSequenceHealth[] {
  const byType = new Map<EcfType, { remaining: number; size: number; expiresOn?: string }>();
  for (const { sequence, remaining, usable } of states) {
    const health = byType.get(sequence.documentType) ?? { remaining: 0, size: 0 };
    if (usable) {
      health.remaining += remaining;
      health.size += sequence.rangeEnd - sequence.rangeStart + 1;
      const { expiresOn } = sequence;
      if (expiresOn && (!health.expiresOn || expiresOn < health.expiresOn)) {
        health.expiresOn = expiresOn;
      }
    }
    byType.set(sequence.documentType, health);
  }
  return [...byType].map(([documentType, { remaining, size, expiresOn }]) => ({
    documentType,
    remaining,
    expiresOn,
    health: remaining === 0 ? 'none' : remaining <= size * LOW_SEQUENCE_SHARE ? 'low' : 'ok',
  }));
}

export interface RecordSequenceInput {
  documentType: EcfType;
  rangeStart: number;
  rangeEnd: number;
  /** The last day it is valid (`YYYY-MM-DD`); none for types 32 and 34. */
  expiresOn?: string;
}

/** A recorded range, with what it has left and whether it can number documents now. */
export interface SequenceState {
  sequence: SequenceDocument;
  remaining: number;
  usable: boolean;
}

/** An e-NCF handed out to a document, and the range it came from. */
export interface Allocation {
  sequence: SequenceDocument;
  number: number;
  encf: string;
}

export interface SequencesDependencies {
  logger: Logger;
  now: () => Date;
  /** Tells the Organization's webhook when a range runs low. */
  events?: WebhookEmitter;
}

/** How many numbers of `sequence` remain after `number`, leaving out ranges cancelled at DGII. */
function remainingAfter(sequence: SequenceAttributes, number: number): number {
  const cancelled = sequence.annulled.reduce(
    (count, { from, to }) => count + Math.max(0, to - Math.max(from, number + 1) + 1),
    0,
  );
  return sequence.rangeEnd - number - cancelled;
}

export function createSequences({ logger, now, events }: SequencesDependencies) {
  /**
   * Records a range DGII authorized the current tenant. Throws `SequenceRangeError` when it overlaps
   * a range already recorded for the same type, which would hand an e-NCF out twice.
   */
  async function record(input: RecordSequenceInput): Promise<SequenceDocument> {
    const environment = await currentEnvironment();
    const overlapping = await Sequence.exists({
      environment,
      documentType: input.documentType,
      rangeStart: { $lte: input.rangeEnd },
      rangeEnd: { $gte: input.rangeStart },
    });
    if (overlapping) {
      throw new SequenceRangeError(
        `The range ${input.rangeStart}–${input.rangeEnd} overlaps a type ${input.documentType} range already recorded`,
      );
    }
    const sequence = await Sequence.create({ ...input, environment, next: input.rangeStart });
    logger.info(
      {
        audit: 'sequence_recorded',
        organizationId: String(currentOrganizationId('Recording a sequence')),
        sequenceId: String(sequence._id),
        documentType: input.documentType,
        rangeStart: input.rangeStart,
        rangeEnd: input.rangeEnd,
        expiresOn: input.expiresOn,
      },
      'e-NCF range recorded',
    );
    return sequence;
  }

  /**
   * What `sequence` has left, and whether it is usable: active, with numbers left (beyond any
   * cancelled at DGII) and not expired, which is what allocation requires.
   */
  function state(sequence: SequenceDocument): SequenceState {
    const remaining =
      sequence.status === 'active' ? remainingAfter(sequence, sequence.next - 1) : 0;
    const expired = !!sequence.expiresAt && sequence.expiresAt <= now();
    return { sequence, remaining, usable: remaining > 0 && !expired };
  }

  /** The current tenant's ranges in the DGII environment it is in, by type and start. */
  async function list(): Promise<SequenceState[]> {
    const sequences = await Sequence.find({ environment: await currentEnvironment() }).sort({
      documentType: 1,
      rangeStart: 1,
    });
    return sequences.map(state);
  }

  /**
   * Hands out the next e-NCF of `documentType`, inside `session`: the transaction that stores the
   * document it numbers, from the ranges of `environment` (the Organization's, unless the caller
   * already knows it). Ranges expiring first are used first. Throws `NoSequenceAvailableError`
   * when none can.
   */
  async function allocate(
    documentType: EcfType,
    session: ClientSession,
    environment?: DgiiEnvironment,
  ): Promise<Allocation> {
    const at = now();
    const candidates = await Sequence.find({
      environment: environment ?? (await currentEnvironment()),
      documentType,
      status: 'active',
      $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: at } }],
      $expr: { $lte: ['$next', '$rangeEnd'] },
    })
      .sort({ expiresAt: 1, rangeStart: 1 })
      .session(session);

    for (const sequence of candidates) {
      try {
        const number = await allocateSequenceNumber(sequence._id, session, at);
        return { sequence, number, encf: encfOf(documentType, number) };
      } catch (err) {
        // Taken by a concurrent allocation since it was read: try the next range.
        if (!(err instanceof SequenceUnavailableError)) throw err;
      }
    }
    throw new NoSequenceAvailableError(documentType);
  }

  /**
   * Warns, once, when an allocation leaves its range low (`LOW_SEQUENCE_SHARE`) and when it takes
   * the last number: in the log and to the Organization's webhook (`sequence.low`). Called once the
   * document is stored. Its users' e-mail is `sequenceNotices.ts`'s.
   */
  function reportLevel({ sequence, number, encf }: Allocation): void {
    const remaining = remainingAfter(sequence, number);
    const size = sequence.rangeEnd - sequence.rangeStart + 1;
    const fields = {
      organizationId: String(sequence.organizationId),
      sequenceId: String(sequence._id),
      documentType: sequence.documentType,
      encf,
      remaining,
    };
    if (remaining === 0) {
      logger.warn({ alert: 'sequence_exhausted', ...fields }, 'e-NCF range exhausted');
    } else if (remaining === Math.ceil(size * LOW_SEQUENCE_SHARE)) {
      logger.warn({ alert: 'sequence_low', ...fields }, 'e-NCF range running low');
    } else {
      return;
    }
    void events?.emit('sequence.low', {
      documentType: sequence.documentType,
      remaining,
      exhausted: remaining === 0,
    });
  }

  return { record, state, list, allocate, reportLevel };
}

export type Sequences = ReturnType<typeof createSequences>;
