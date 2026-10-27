import { createHash } from 'node:crypto';
import { IDEMPOTENCY_KEY_HEADER, idempotencyKeySchema } from '@billingsoft/shared';
import type { RequestHandler } from 'express';
import { model, mongo, Schema } from 'mongoose';
import { AppError } from '../../lib/errors';
import { tenantScopedPlugin } from '../../tenancy/tenantScopedPlugin';

/**
 * Idempotent document creation (implementation plan 11.1; BILLINGSOFT_ARCHITECTURE.md §6.1): a
 * retry of a request with the same `Idempotency-Key` returns the original answer instead of issuing
 * a second, fiscally valid document. Keys are per API key. Records are kept a week.
 */
const idempotencySchema = new Schema(
  {
    apiClientId: { type: Schema.Types.ObjectId, required: true },
    key: { type: String, required: true, maxlength: 255 },
    /** SHA-256 of the request: the same key with another request is a mistake, and is refused. */
    requestHash: { type: String, required: true },
    state: { type: String, enum: ['processing', 'done'], required: true, default: 'processing' },
    responseStatus: { type: Number },
    responseBody: { type: Schema.Types.Mixed },
    createdAt: { type: Date, required: true, default: Date.now, expires: 7 * 24 * 60 * 60 },
  },
  { versionKey: false },
);
idempotencySchema.plugin(tenantScopedPlugin);
idempotencySchema.index({ organizationId: 1, apiClientId: 1, key: 1 }, { unique: true });

export const IdempotencyRecord = model('IdempotencyRecord', idempotencySchema);

/** What a handler answers: the status and JSON body, stored to replay. */
export interface HandlerResult {
  status: number;
  body: unknown;
}

const isDuplicateKey = (err: unknown) =>
  err instanceof mongo.MongoServerError && err.code === 11000;

/**
 * Wraps a handler that creates a document. The key is claimed before the handler runs, so two
 * simultaneous requests cannot both issue; a failed handler releases it, so the retry can.
 */
export function idempotent(
  handler: (req: Parameters<RequestHandler>[0]) => Promise<HandlerResult>,
): RequestHandler {
  return async (req, res) => {
    const parsed = idempotencyKeySchema.safeParse(req.get(IDEMPOTENCY_KEY_HEADER));
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Revise los datos ingresados.', {
        [IDEMPOTENCY_KEY_HEADER]: parsed.error.issues[0]!.message,
      });
    }
    const key = parsed.data;
    const apiClientId = req.apiClient!._id;
    const requestHash = createHash('sha256')
      .update(`${req.method} ${req.path}\n${JSON.stringify(req.body)}`)
      .digest('hex');

    try {
      await IdempotencyRecord.create({ apiClientId, key, requestHash });
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
      const original = await IdempotencyRecord.findOne({ apiClientId, key });
      if (!original) throw new AppError(409, 'CONFLICT', 'Try the request again.');
      if (original.requestHash !== requestHash) {
        throw new AppError(
          409,
          'CONFLICT',
          'This Idempotency-Key was already used with a different request.',
        );
      }
      if (original.state !== 'done') {
        throw new AppError(409, 'CONFLICT', 'A request with this Idempotency-Key is in progress.');
      }
      res
        .set('Idempotent-Replayed', 'true')
        .status(original.responseStatus!)
        .json(original.responseBody);
      return;
    }

    let result: HandlerResult;
    try {
      result = await handler(req);
    } catch (err) {
      await IdempotencyRecord.deleteOne({ apiClientId, key });
      throw err;
    }
    await IdempotencyRecord.updateOne(
      { apiClientId, key },
      {
        state: 'done',
        responseStatus: result.status,
        // As sent: JSON drops what is undefined.
        responseBody: JSON.parse(JSON.stringify(result.body)),
      },
    );
    res.status(result.status).json(result.body);
  };
}
