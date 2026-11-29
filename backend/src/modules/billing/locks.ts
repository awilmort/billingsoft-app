import {
  TRANSFER_CHARGE_KINDS,
  TRANSFER_OVERDUE_LOCK_DAYS,
  type AccountLock,
  type ChargeStatus,
} from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { addDays, dominicanDate } from '../../lib/dominicanTime';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { Organization } from '../organizations/organization.model';
import { BillingCharge } from './billingCharge.model';
import { pesos } from './chargeMath';
import { billingRecipient } from './recipient';

/**
 * Locking an Organization that does not pay (BILLINGSOFT_ARCHITECTURE.md §4.6). One that pays by
 * transfer is locked when a charge goes unpaid: an operator confirms transfers by hand, so a charge
 * not confirmed within `TRANSFER_OVERDUE_LOCK_DAYS` of its due date locks the Organization, and
 * confirming the payment lifts the lock. An operator can also lock and unlock an Organization by
 * hand, which only an operator lifts. A locked Organization cannot issue; its documents and data
 * stay available. A partner's customers are locked with their partner.
 */

/** The lock an Organization has, as the console shows it; nothing when it has none. */
export const toAccountLock = (organization: {
  lock?: {
    reason: AccountLock['reason'];
    at: Date;
    by?: string | null;
    note?: string | null;
  } | null;
}): { lock: AccountLock } | Record<string, never> =>
  organization.lock
    ? {
        lock: {
          reason: organization.lock.reason,
          at: organization.lock.at.toISOString(),
          ...(organization.lock.by && { by: organization.lock.by }),
          ...(organization.lock.note && { note: organization.lock.note }),
        },
      }
    : {};

/** The charges to pay by transfer that are past their due date and the days of grace, unpaid. */
export const overdueTransferCharges = (now: Date) => ({
  kind: { $in: [...TRANSFER_CHARGE_KINDS] },
  isCurrent: true,
  status: { $in: ['open', 'partial'] as ChargeStatus[] },
  dueDate: { $lt: addDays(dominicanDate(now), -TRANSFER_OVERDUE_LOCK_DAYS) },
});

/**
 * Lifts the lock the billing job put on an Organization once nothing it owes is overdue, which a
 * payment, or a charge that was cancelled, brings about. Leaves an operator's lock, which only an
 * operator lifts, and answers whether it lifted one.
 */
export async function releaseOverdueLock(
  organizationId: Types.ObjectId,
  now: Date,
): Promise<boolean> {
  if (await BillingCharge.exists({ organizationId, ...overdueTransferCharges(now) })) return false;
  const lifted = await Organization.updateOne(
    { _id: organizationId, 'lock.reason': 'overdue' },
    { $unset: { lock: 1 } },
  );
  return lifted.modifiedCount > 0;
}

export interface LocksDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
}

export function createLocks({ logger, now, emailSender, appOrigin }: LocksDependencies) {
  /** Tells the Organization it was locked, and why. A failure is logged, never thrown. */
  async function tell(organizationId: Types.ObjectId, owed: number): Promise<void> {
    try {
      const organization = await Organization.findById(organizationId);
      const to = organization && (await billingRecipient(organization));
      if (!to) return;
      const subject = 'Su cuenta de BillingSoft está bloqueada';
      await emailSender.send(
        brandedEmail(
          to,
          subject,
          {
            preheader: 'No hemos podido confirmar el pago de su transferencia.',
            heading: subject,
            paragraphs: [
              `No hemos podido confirmar el pago por transferencia de ${organization.razonSocial}: hay ${pesos(owed)} pendientes, vencidos hace más de ${TRANSFER_OVERDUE_LOCK_DAYS} días. Por eso no puede emitir comprobantes por ahora; sus documentos y sus datos siguen disponibles.`,
              'Si ya pagó, envíenos el comprobante de la transferencia y la desbloquearemos en cuanto lo confirmemos. Si no, realice el pago.',
            ],
            action: { label: 'Ver mis cobros', url: `${appOrigin}/suscripcion` },
          },
          appOrigin,
        ),
      );
    } catch (err) {
      logger.warn({ err, organization: String(organizationId) }, 'Could not email a lock');
    }
  }

  return {
    /**
     * The billing job's pass: locks every Organization with a charge to pay by transfer that is
     * unpaid past its due date and the days of grace, and tells it. Idempotent: one already locked
     * (by the job or an operator) is left as it is. Returns how many it locked.
     */
    async sweep(): Promise<{ locked: number }> {
      const overdue = await BillingCharge.find(overdueTransferCharges(now())).select(
        'organizationId balance',
      );
      const owed = new Map<string, number>();
      for (const charge of overdue) {
        const id = String(charge.organizationId);
        owed.set(id, (owed.get(id) ?? 0) + charge.balance);
      }
      let locked = 0;
      for (const [id, amount] of owed) {
        const claimed = await Organization.findOneAndUpdate(
          {
            _id: id,
            isActive: true,
            lock: { $exists: false },
            'billing.paused': { $ne: true },
          },
          { $set: { lock: { reason: 'overdue', at: now() } } },
        );
        if (!claimed) continue;
        locked++;
        await tell(claimed._id, amount);
      }
      return { locked };
    },

    /** An operator locks the Organization, with what they agreed or found; replaces the job's lock. */
    async lock(organizationId: Types.ObjectId, by: string, note?: string): Promise<boolean> {
      const organization = await Organization.findById(organizationId);
      if (!organization) throw new AppError(404, 'NOT_FOUND', 'Organización no encontrada.');
      if (organization.lock?.reason === 'operator') return false;
      organization.set('lock', {
        reason: 'operator',
        at: now(),
        by,
        ...(note && { note }),
      });
      await organization.save();
      return true;
    },

    /**
     * An operator lifts the lock they put on the Organization; answers whether it had one. The
     * job's lock is lifted by the payment it waits for, not by hand: lifting it with the charge
     * still unpaid would only be undone by the next pass.
     */
    async unlock(organizationId: Types.ObjectId): Promise<boolean> {
      const organization = await Organization.findById(organizationId);
      if (!organization) throw new AppError(404, 'NOT_FOUND', 'Organización no encontrada.');
      if (!organization.lock) return false;
      if (organization.lock.reason === 'overdue') {
        throw new AppError(
          409,
          'CONFLICT',
          'Esta cuenta se bloqueó por un cobro vencido: se desbloquea al confirmar su pago, o al anular el cobro.',
        );
      }
      await Organization.updateOne({ _id: organizationId }, { $unset: { lock: 1 } });
      return true;
    },
  };
}

export type Locks = ReturnType<typeof createLocks>;
