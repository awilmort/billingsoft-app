import { createHmac, randomUUID } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import {
  WEBHOOK_EVENT_ID_HEADER,
  WEBHOOK_EVENT_TYPE_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  type WebhookDelivery,
  type WebhookEventType,
  type WebhookResponse,
  type WebhookSecretResponse,
} from '@billingsoft/shared';
import mongoose, { type Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { SecretBox } from '../../lib/secretBox';
import { generateToken } from '../../lib/token';
import {
  currentOrganizationId,
  findOrganizationsWithWork,
  runWithTenant,
} from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import { publicOnlyLookup, resolvedProblem } from './ssrf';
import {
  WebhookDeliveryRecord,
  WebhookEndpoint,
  type WebhookDeliveryAttributes,
} from './webhook.model';

/** Sends a signed event to a webhook URL; resolves with the HTTP status the consumer answered. */
export type WebhookSender = (request: {
  url: string;
  headers: Record<string, string>;
  body: string;
}) => Promise<number>;

export const DELIVERY_TIMEOUT_MS = 10_000;
/** Retries wait 1 minute, then twice as long each time (capped at 6 hours). */
export const FIRST_RETRY_DELAY_MS = 60_000;
export const MAX_RETRY_DELAY_MS = 6 * 60 * 60_000;
/** After this many attempts a delivery is recorded as failed: about 8 hours of trying. */
export const MAX_DELIVERY_ATTEMPTS = 10;
/** A delivery being attempted is not claimed again for this long: longer than one attempt takes. */
const CLAIM_LEASE_MS = 2 * DELIVERY_TIMEOUT_MS;
const ACTOR = 'system:webhooks';

/** How long to wait after `attempts` failed attempts before the next. */
export const retryDelay = (attempts: number) =>
  Math.min(FIRST_RETRY_DELAY_MS * 2 ** (attempts - 1), MAX_RETRY_DELAY_MS);

/** `t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">`: what consumers verify (and may reject if `t` is old). */
export function signWebhook(secret: string, body: string, at: Date): string {
  const timestamp = Math.floor(at.getTime() / 1000);
  const mac = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${mac}`;
}

/**
 * The real sender: HTTPS to the URL, connecting only to public addresses (judged at connection
 * time, so DNS rebinding cannot redirect it), no redirects followed, with a time limit.
 */
export const httpsWebhookSender: WebhookSender = ({ url, headers, body }) =>
  new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        lookup: publicOnlyLookup,
        timeout: DELIVERY_TIMEOUT_MS,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
    req.end(body);
  });

export interface WebhooksDependencies {
  secrets: SecretBox;
  send?: WebhookSender;
  logger: Logger;
  now: () => Date;
}

const toDelivery = (
  delivery: WebhookDeliveryAttributes & { _id: Types.ObjectId },
): WebhookDelivery => ({
  id: String(delivery._id),
  eventId: delivery.eventId,
  type: delivery.type,
  status: delivery.status,
  attempts: delivery.attempts,
  lastStatus: delivery.lastStatus ?? undefined,
  lastError: delivery.lastError ?? undefined,
  nextAttemptAt: delivery.nextAttemptAt?.toISOString(),
  createdAt: delivery.createdAt.toISOString(),
});

/**
 * Webhooks (implementation plan 11.2; BILLINGSOFT_ARCHITECTURE.md §6.3). `emit` queues an event for
 * the current Organization's webhook, if it has one; `deliverDue` (a job) sends what is due,
 * signed, retrying with backoff and recording what it gave up on. Delivery is at least once: a
 * consumer deduplicates on the event id.
 */
export function createWebhooks({
  secrets,
  send = httpsWebhookSender,
  logger,
  now,
}: WebhooksDependencies) {
  const organizationId = () => currentOrganizationId('Managing the webhook');

  /** Checks the URL on its face and what it resolves to; throws 400 on the field `url`. */
  async function checkUrl(url: string): Promise<void> {
    const problem = await resolvedProblem(url);
    if (problem) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Revise los datos ingresados.', { url: problem });
    }
  }

  const newSecret = () => `whsec_${generateToken()}`;

  async function attempt(delivery: WebhookDeliveryAttributes & { _id: Types.ObjectId }) {
    const endpoint = await WebhookEndpoint.findOne();
    let status: number | undefined;
    let error: string | undefined;
    if (!endpoint) {
      error = 'The webhook was removed';
    } else {
      try {
        // Judged again at delivery, not only at registration.
        const problem = await resolvedProblem(delivery.url);
        if (problem) throw new Error(problem);
        status = await send({
          url: delivery.url,
          headers: {
            [WEBHOOK_SIGNATURE_HEADER]: signWebhook(
              secrets.decrypt(endpoint.secret),
              delivery.body,
              now(),
            ),
            [WEBHOOK_EVENT_ID_HEADER]: delivery.eventId,
            [WEBHOOK_EVENT_TYPE_HEADER]: delivery.type,
          },
          body: delivery.body,
        });
      } catch (err) {
        error = err instanceof Error ? err.message.slice(0, 300) : 'Delivery failed';
      }
    }

    const attempts = delivery.attempts + 1;
    if (status !== undefined && status >= 200 && status < 300) {
      await WebhookDeliveryRecord.updateOne(
        { _id: delivery._id },
        {
          $set: { status: 'delivered', attempts, lastStatus: status },
          $unset: { nextAttemptAt: 1, lastError: 1 },
        },
      );
      return;
    }
    const lastError = error ?? `The consumer answered ${String(status)}`;
    if (attempts >= MAX_DELIVERY_ATTEMPTS || !endpoint) {
      logger.error(
        { organizationId: String(delivery.organizationId), eventId: delivery.eventId, attempts },
        'Webhook delivery failed for good',
      );
      await WebhookDeliveryRecord.updateOne(
        { _id: delivery._id },
        {
          $set: { status: 'failed', attempts, lastStatus: status, lastError },
          $unset: { nextAttemptAt: 1 },
        },
      );
      return;
    }
    await WebhookDeliveryRecord.updateOne(
      { _id: delivery._id },
      {
        $set: {
          attempts,
          lastStatus: status,
          lastError,
          nextAttemptAt: new Date(now().getTime() + retryDelay(attempts)),
        },
      },
    );
  }

  /** Claims the current tenant's next due delivery, so a second instance cannot send it too. */
  const claim = () =>
    WebhookDeliveryRecord.findOneAndUpdate(
      { status: 'pending', nextAttemptAt: { $lte: now() } },
      { $set: { nextAttemptAt: new Date(now().getTime() + CLAIM_LEASE_MS) } },
      { sort: { nextAttemptAt: 1 }, returnDocument: 'after' },
    );

  return {
    /**
     * Queues `type` for the current Organization's webhook. Never throws: an event that cannot be
     * queued is logged, and must not undo what happened.
     */
    async emit(type: WebhookEventType, data: Record<string, unknown>): Promise<void> {
      try {
        const endpoint = await WebhookEndpoint.findOne();
        if (!endpoint) return;
        const eventId = randomUUID();
        await WebhookDeliveryRecord.create({
          eventId,
          type,
          url: endpoint.url,
          body: JSON.stringify({
            id: eventId,
            type,
            organizationId: String(organizationId()),
            createdAt: now().toISOString(),
            data,
          }),
          nextAttemptAt: now(),
        });
      } catch (err) {
        logger.error({ err, type }, 'Could not queue a webhook event');
      }
    },

    /** The job: sends the due deliveries of every Organization, each in its own tenant context. */
    async deliverDue(): Promise<number> {
      const organizationIds = await findOrganizationsWithWork(
        { reason: 'find webhook deliveries due', actor: ACTOR, logger },
        () =>
          WebhookDeliveryRecord.distinct('organizationId', {
            status: 'pending',
            nextAttemptAt: { $lte: now() },
          }),
      );
      let delivered = 0;
      for (const id of organizationIds) {
        await runWithTenant(id, async () => {
          for (let delivery = await claim(); delivery; delivery = await claim()) {
            await attempt(delivery);
            delivered += 1;
          }
        });
      }
      return delivered;
    },

    async get(): Promise<WebhookResponse> {
      const [endpoint, deliveries] = await Promise.all([
        WebhookEndpoint.findOne(),
        WebhookDeliveryRecord.find().sort({ createdAt: -1, _id: -1 }).limit(25),
      ]);
      return {
        webhook: endpoint && { url: endpoint.url, createdAt: endpoint.createdAt.toISOString() },
        deliveries: deliveries.map(toDelivery),
      };
    },

    /** Registers the webhook URL; a first registration also creates the secret, shown once. */
    async set(url: string, actor: string): Promise<WebhookSecretResponse> {
      await checkUrl(url);
      const existing = await WebhookEndpoint.findOne();
      const secret = existing ? undefined : newSecret();
      const endpoint = await mongoose.connection.transaction(async (session) => {
        const saved = existing ?? new WebhookEndpoint({ organizationId: organizationId() });
        saved.url = url;
        if (secret) saved.secret = secrets.encrypt(secret);
        await saved.save({ session });
        await recordAudit({ actor, action: 'webhook.set', details: { url } }, logger, session);
        return saved;
      });
      return {
        webhook: { url: endpoint.url, createdAt: endpoint.createdAt.toISOString() },
        secret,
      };
    },

    /** Replaces the secret deliveries are signed with; the new one is shown once. */
    async rotateSecret(actor: string): Promise<WebhookSecretResponse> {
      const endpoint = await WebhookEndpoint.findOne();
      if (!endpoint) throw new AppError(404, 'NOT_FOUND', 'Todavía no hay un webhook registrado.');
      const secret = newSecret();
      await mongoose.connection.transaction(async (session) => {
        endpoint.secret = secrets.encrypt(secret);
        await endpoint.save({ session });
        await recordAudit({ actor, action: 'webhook.secret_rotated' }, logger, session);
      });
      return {
        webhook: { url: endpoint.url, createdAt: endpoint.createdAt.toISOString() },
        secret,
      };
    },

    /** Removes the webhook: queued events are not sent (recorded as failed on their next attempt). */
    async remove(): Promise<void> {
      await WebhookEndpoint.deleteOne({});
    },
  };
}

export type Webhooks = ReturnType<typeof createWebhooks>;
/** What the services that cause events need of webhooks. */
export type WebhookEmitter = Pick<Webhooks, 'emit'>;
