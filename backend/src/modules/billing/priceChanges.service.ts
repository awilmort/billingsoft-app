import {
  PRICE_CHANGE_MIN_NOTICE_DAYS,
  PRICED_PLAN_IDS,
  type CreatePriceChangeRequest,
  type PriceChange,
  type PricedPlanId,
} from '@billingsoft/shared';
import type { HydratedDocument, Types } from 'mongoose';
import { addDays, daysBetween, dominicanDate } from '../../lib/dominicanTime';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { CollectionMandate } from '../collections/collectionMandate.model';
import { Organization } from '../organizations/organization.model';
import { priceChangeNoticeOf } from '../subscriptions/priceChangeNotice';
import { pesos } from './chargeMath';
import { currentPrices, setPlanPrice } from './planPrices';
import {
  PriceChange as PriceChangeModel,
  scheduledPriceChange,
  type PriceChangeAttributes,
} from './priceChange.model';
import { billingRecipient } from './recipient';

type Document = HydratedDocument<PriceChangeAttributes>;

const dmy = (date: string) => date.split('-').reverse().join('/');

export interface PriceChangesDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
  /** Stops an Organization's automatic card renewal (collections); absent when cards are off. */
  stopRenewal?: (organizationId: Types.ObjectId, by: string) => Promise<void>;
}

/**
 * Changing prices for Organizations already subscribed. A card subscription's amount is fixed at
 * HandyPay, so a new price reaches an Organization only when it confirms it, with a new
 * subscription that begins when the term it paid for ends. The terms and conditions it accepted
 * reserve BillingSoft's right to change prices, and this is how: an operator schedules the new
 * prices at least `PRICE_CHANGE_MIN_NOTICE_DAYS` ahead; every affected Organization is emailed at
 * once and a week before; on the day the price list takes the new prices and a subscription not
 * confirmed stops renewing, so nobody is charged a price it did not accept.
 */
export function createPriceChanges({
  logger,
  now,
  emailSender,
  appOrigin,
  stopRenewal,
}: PriceChangesDependencies) {
  /** The live subscriptions a change touches: those whose plan price differs from the new one. */
  async function liveMandates(change: Document) {
    const live = await CollectionMandate.find({ status: { $in: ['active', 'past_due'] } });
    return live.filter((mandate) => {
      const plan = mandate.snapshot.plan as PricedPlanId;
      const next = change.prices[plan];
      const authorized = String(mandate.snapshot.priceChangeId) === String(change._id);
      return authorized || (next !== undefined && mandate.snapshot.monthlyPrice !== next);
    });
  }

  const isAuthorized = (change: Document, mandate: { snapshot: { priceChangeId?: unknown } }) =>
    String(mandate.snapshot.priceChangeId) === String(change._id);

  async function summary(change: Document): Promise<PriceChange> {
    const affected = change.status === 'scheduled' ? await liveMandates(change) : [];
    return {
      id: String(change._id),
      effectiveOn: change.effectiveOn,
      prices: {
        essential: change.prices.essential,
        pro: change.prices.pro,
        max: change.prices.max,
        partner: change.prices.partner,
      },
      status: change.status,
      ...(change.announcedAt && { announcedAt: change.announcedAt.toISOString() }),
      ...(change.appliedAt && { appliedAt: change.appliedAt.toISOString() }),
      createdBy: change.createdBy,
      createdAt: change.createdAt.toISOString(),
      affected: affected.length,
      authorized: affected.filter((mandate) => isAuthorized(change, mandate)).length,
    };
  }

  /** Emails the Organizations that still have to confirm the price. Returns how many were told. */
  async function tell(change: Document, kind: 'announce' | 'remind'): Promise<number> {
    let told = 0;
    for (const mandate of await liveMandates(change)) {
      if (isAuthorized(change, mandate)) continue;
      const organization = await Organization.findById(mandate.organizationId);
      const to = organization && (await billingRecipient(organization));
      const notice = organization && (await priceChangeNoticeOf(organization, now()));
      if (!organization || !to || !notice) continue;
      try {
        await emailSender.send(
          brandedEmail(
            to,
            kind === 'announce'
              ? 'Cambia el precio de su plan de BillingSoft'
              : 'Recuerde confirmar el nuevo precio de su plan de BillingSoft',
            {
              preheader: `A partir del ${dmy(change.effectiveOn)} su plan costará ${pesos(notice.newTotal)}.`,
              heading:
                kind === 'announce'
                  ? 'Cambia el precio de su plan'
                  : 'Confirme el nuevo precio de su plan',
              paragraphs: [
                `A partir del ${dmy(change.effectiveOn)}, cada cobro de la suscripción de ${organization.razonSocial} será de ${pesos(notice.newTotal)} (hoy es de ${pesos(notice.currentTotal)}), con el cargo de la tarjeta incluido.`,
                'Para continuar al nuevo precio, confírmelo desde su panel. No se le cobra nada hoy: la tarjeta se cobra el día en que vence lo que ya pagó, el mismo día de siempre.',
                `Si no lo confirma, su suscripción actual no se renovará después del ${dmy(change.effectiveOn)}: terminará cuando venza lo que ya pagó y BillingSoft dejará de emitir comprobantes hasta que pague.`,
              ],
              action: { label: 'Confirmar el nuevo precio', url: `${appOrigin}/suscripcion` },
            },
            appOrigin,
          ),
        );
        told++;
      } catch (err) {
        logger.warn(
          { err, organization: String(organization._id) },
          'Could not email a price change',
        );
      }
    }
    return told;
  }

  async function apply(change: Document): Promise<void> {
    for (const plan of PRICED_PLAN_IDS) {
      await setPlanPrice(plan, change.prices[plan], `price-change:${String(change._id)}`, now());
    }
    let pending = 0;
    for (const mandate of await liveMandates(change)) {
      if (isAuthorized(change, mandate)) continue;
      try {
        await stopRenewal?.(mandate.organizationId, 'system:price-change');
        const organization = await Organization.findById(mandate.organizationId);
        const to = organization && (await billingRecipient(organization));
        if (organization && to) {
          await emailSender.send(
            brandedEmail(
              to,
              'Su suscripción de BillingSoft no se renovará',
              {
                preheader: 'Confirme el nuevo precio para seguir usando BillingSoft.',
                heading: 'Su suscripción no se renovará',
                paragraphs: [
                  `El precio de su plan cambió el ${dmy(change.effectiveOn)} y no confirmó el nuevo. Por eso no le cobraremos de nuevo al precio anterior: su suscripción termina cuando venza lo que ya pagó.`,
                  'Suscríbase desde su panel al nuevo precio para seguir emitiendo comprobantes sin interrupción: si lo hace antes de que venza lo que pagó, no se le cobra dos veces.',
                ],
                action: { label: 'Suscribirme', url: `${appOrigin}/suscripcion` },
              },
              appOrigin,
            ),
          );
        }
      } catch (err) {
        pending++;
        logger.warn(
          { err, organization: String(mandate.organizationId) },
          'Could not stop a renewal',
        );
      }
    }
    // Left scheduled while a renewal could not be stopped: the next run tries again.
    if (pending === 0) {
      await PriceChangeModel.updateOne(
        { _id: change._id },
        { $set: { status: 'applied', appliedAt: now() } },
      );
    }
  }

  return {
    /** The pending change first, then the history. */
    async list(): Promise<PriceChange[]> {
      const changes = await PriceChangeModel.find().sort({ createdAt: -1 }).limit(20);
      return Promise.all(changes.map(summary));
    },

    /** Schedules new prices and tells the Organizations they affect. */
    async schedule(request: CreatePriceChangeRequest, by: string): Promise<PriceChange> {
      const earliest = addDays(dominicanDate(now()), PRICE_CHANGE_MIN_NOTICE_DAYS);
      if (request.effectiveOn < earliest) {
        const message = `Avise con al menos ${PRICE_CHANGE_MIN_NOTICE_DAYS} días: la fecha más cercana es el ${dmy(earliest)}.`;
        throw new AppError(400, 'VALIDATION_ERROR', message, { effectiveOn: message });
      }
      const current = await currentPrices();
      if (PRICED_PLAN_IDS.every((plan) => current[plan] === request.prices[plan])) {
        const message = 'Esos precios son los que ya tienen los planes.';
        throw new AppError(400, 'VALIDATION_ERROR', message, { prices: message });
      }
      if (await scheduledPriceChange()) {
        throw new AppError(
          409,
          'CONFLICT',
          'Ya hay un cambio de precio programado: cancélelo antes de programar otro.',
        );
      }
      const change = await PriceChangeModel.create({ ...request, createdBy: by });
      await tell(change, 'announce');
      await PriceChangeModel.updateOne({ _id: change._id }, { $set: { announcedAt: now() } });
      return summary((await PriceChangeModel.findById(change._id))!);
    },

    /** Cancels a change that has not taken effect. Whoever confirmed it keeps what they confirmed. */
    async cancel(id: Types.ObjectId): Promise<PriceChange> {
      const canceled = await PriceChangeModel.findOneAndUpdate(
        { _id: id, status: 'scheduled' },
        { $set: { status: 'canceled' } },
        { returnDocument: 'after' },
      );
      if (!canceled)
        throw new AppError(404, 'NOT_FOUND', 'No hay un cambio programado con ese id.');
      return summary(canceled);
    },

    /** The job's pass: the reminder a week before, and the change itself on its day. */
    async run(): Promise<{ reminded: number; applied: boolean }> {
      const change = await scheduledPriceChange();
      if (!change) return { reminded: 0, applied: false };
      const today = dominicanDate(now());
      if (today >= change.effectiveOn) {
        await apply(change);
        return { reminded: 0, applied: true };
      }
      if (!change.reminderSentAt && daysBetween(today, change.effectiveOn) <= 7) {
        const claimed = await PriceChangeModel.findOneAndUpdate(
          { _id: change._id, reminderSentAt: { $exists: false } },
          { $set: { reminderSentAt: now() } },
        );
        if (claimed) return { reminded: await tell(change, 'remind'), applied: false };
      }
      return { reminded: 0, applied: false };
    },
  };
}

export type PriceChanges = ReturnType<typeof createPriceChanges>;
