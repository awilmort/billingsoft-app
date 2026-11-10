import {
  ECF_TYPE_RULES,
  recordSequenceRequestSchema,
  type Sequence as SequenceBody,
  type SequenceListResponse,
  type SequenceResponse,
} from '@billingsoft/shared';
import { Router, type RequestHandler } from 'express';
import type { z } from 'zod';
import { AppError } from '../../lib/errors';
import { validateBody } from '../../middleware/validate';
import { requirePermission } from '../roles/permissions';
import { SequenceRangeError, type Sequences, type SequenceState } from './sequences.service';

type RecordSequenceInput = z.output<typeof recordSequenceRequestSchema>;

function toSequenceBody({ sequence, remaining, usable }: SequenceState): SequenceBody {
  return {
    id: String(sequence._id),
    documentType: sequence.documentType,
    rangeStart: sequence.rangeStart,
    rangeEnd: sequence.rangeEnd,
    next: sequence.next,
    expiresOn: sequence.expiresOn ?? undefined,
    remaining,
    usable,
  };
}

/** Whether `input`'s expiry suits its type: required where ranges expire, refused elsewhere. */
function checkExpiry({ documentType, expiresOn }: RecordSequenceInput): void {
  const expires = ECF_TYPE_RULES[documentType].sequenceExpires;
  if (expires && !expiresOn) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Revise los datos ingresados.', {
      expiresOn: `Indique hasta cuándo vale la secuencia: las del tipo ${documentType} vencen.`,
    });
  }
  if (!expires && expiresOn) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Revise los datos ingresados.', {
      expiresOn: `Las secuencias del tipo ${documentType} no vencen: deje la fecha vacía.`,
    });
  }
}

/**
 * The handlers of the e-NCF ranges DGII authorized the Organization (BILLINGSOFT_ARCHITECTURE.md
 * §3.6), which issuing numbers documents from, shared by the dashboard (`/api/sequences`) and the
 * public API (`/v1/sequences`). Recording one is audit-logged by the sequence manager.
 */
export function sequencesHandlers(sequences: Pick<Sequences, 'list' | 'record' | 'state'>) {
  return {
    list: (async (_req, res) => {
      const body: SequenceListResponse = {
        sequences: (await sequences.list()).map(toSequenceBody),
      };
      res.json(body);
    }) satisfies RequestHandler,

    record: [
      validateBody(recordSequenceRequestSchema),
      (async (req, res) => {
        const input = req.body as RecordSequenceInput;
        checkExpiry(input);
        let recorded;
        try {
          recorded = await sequences.record(input);
        } catch (err) {
          if (err instanceof SequenceRangeError) {
            const message = 'El rango se superpone con otro ya registrado para ese tipo.';
            throw new AppError(409, 'CONFLICT', message, { rangeStart: message });
          }
          throw err;
        }
        const body: SequenceResponse = { sequence: toSequenceBody(sequences.state(recorded)) };
        res.status(201).json(body);
      }) satisfies RequestHandler,
    ],
  };
}

/** `/api/sequences`, for the dashboard. Mounted behind `tenantFromSession`. */
export function sequencesRouter(sequences: Pick<Sequences, 'list' | 'record' | 'state'>): Router {
  const handlers = sequencesHandlers(sequences);
  const router = Router();
  router.use(requirePermission('billing.sequences.manage'));
  router.get('/', handlers.list);
  router.post('/', ...handlers.record);
  return router;
}
