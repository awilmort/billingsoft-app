import {
  isTransferCharge,
  pricedPlanOf,
  termsOf,
  type ApproveTransferRequest,
  type OfferedPlanId,
  type OwnTransfer,
  type StartTransferRequest,
  type TransferInstructionsResponse,
  type TransferQuoteResponse,
} from '@billingsoft/shared';
import mongoose, { isValidObjectId, type HydratedDocument, type Types } from 'mongoose';
import { userActor } from '../../lib/actor';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import { CollectionMandate } from '../collections/collectionMandate.model';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { billingOf, contractFor, FREE_PLAN_MESSAGE } from '../subscriptions/billing';
import { BillingCharge } from './billingCharge.model';
import { PLAN_NAME_ES } from './chargeLines';
import { chargeTotals, dayEs, pesos } from './chargeMath';
import type { Charges } from './charges.service';
import { createOperatorAlert } from './operatorAlert';
import { currentPrices } from './planPrices';
import type { Payments } from './payments.service';
import { billingRecipient } from './recipient';
import { getBillingSettings } from './settings';
import { TransferRequest, type TransferRequestAttributes } from './transferRequest.model';

export type TransferRequestDocument = HydratedDocument<TransferRequestAttributes>;

export interface TransfersDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
  charges: Pick<Charges, 'generate'>;
  payments: Pick<Payments, 'record'>;
  /** Ends the card subscription of an Organization that moves to transfers: absent without cards. */
  endCardSubscription?: (organizationId: Types.ObjectId, by: string) => Promise<void>;
}

/** What an Organization is told of a transfer it reported. */
export const toOwnTransfer = (request: TransferRequestDocument): OwnTransfer => ({
  status: request.status,
  requestedAt: request.createdAt.toISOString(),
  ...(request.reason && { reason: request.reason }),
});

/**
 * Paying by bank transfer (shared `transfers.ts`): an Organization chooses it, or reports that it
 * paid a charge, and an operator confirms the money arrived (recording the payment, which issues
 * its e-CF) or rejects it. The Organization works meanwhile; one whose transfer is not confirmed
 * by the charge's due date and a few days after is locked (`locks.ts`).
 */
export function createTransfers({
  logger,
  now,
  emailSender,
  appOrigin,
  charges,
  payments,
  endCardSubscription,
}: TransfersDependencies) {
  const alertOperators = createOperatorAlert({ emailSender, appOrigin, logger });

  async function instructions(): Promise<TransferInstructionsResponse> {
    const { paymentInstructions, receiptPhone } = await getBillingSettings();
    return {
      available: paymentInstructions.trim() !== '',
      instructions: paymentInstructions,
      receiptPhone,
    };
  }

  /** The Organization asking, if it may pay by transfer: a plan of the price list, paid by itself. */
  async function requireEligible(organizationId: Types.ObjectId) {
    const organization = await Organization.findById(organizationId);
    if (!organization) throw new AppError(404, 'NOT_FOUND', 'Organización no encontrada.');
    if (
      organization.partnerId ||
      !pricedPlanOf(organization.plan) ||
      organization.plan === 'partner'
    ) {
      throw new AppError(
        409,
        'CONFLICT',
        'Su plan lo gestiona BillingSoft o su proveedor: no se elige la forma de pago.',
      );
    }
    if (!(await instructions()).available) {
      throw new AppError(409, 'CONFLICT', 'Las transferencias no están disponibles por ahora.');
    }
    return organization;
  }

  /** What the plan and interval cost by transfer: the price after the discount, and ITBIS. */
  async function quote(
    organizationId: Types.ObjectId,
    request: Pick<StartTransferRequest, 'plan' | 'billingInterval'>,
  ): Promise<TransferQuoteResponse> {
    const organization = await requireEligible(organizationId);
    const plan = request.plan ?? (organization.plan as OfferedPlanId);
    const billingInterval = request.billingInterval ?? organization.billingInterval;
    const { charge } = billingOf(
      {
        plan,
        billingInterval,
        discount: organization.discount,
        partnerId: undefined,
        contract: contractFor(organization, plan, billingInterval),
      },
      0,
      await currentPrices(),
    );
    if (!charge || charge.total <= 0) throw new AppError(409, 'CONFLICT', FREE_PLAN_MESSAGE);
    const { tax } = await getBillingSettings();
    const totals = chargeTotals([charge.total], tax);
    return {
      plan,
      billingInterval,
      quote: {
        lines: [
          {
            kind: 'plan',
            description: `Suscripción BillingSoft — plan ${PLAN_NAME_ES[plan]} (${billingInterval === 'annual' ? 'anual' : 'mensual'})`,
            amount: charge.total,
          },
        ],
        ...totals,
      },
    };
  }

  /** Records that the charge was reported paid, and tells the operators to look for it in the bank. */
  async function createRequest(
    charge: {
      _id: Types.ObjectId;
      number: string;
      organizationId: Types.ObjectId;
      balance: number;
    },
    userId: Types.ObjectId,
  ): Promise<TransferRequestDocument> {
    let request: TransferRequestDocument;
    try {
      request = await TransferRequest.create({
        organizationId: charge.organizationId,
        chargeId: charge._id,
        amount: charge.balance,
        requestedBy: userId,
      });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw new AppError(409, 'CONFLICT', 'Ya informó este pago: lo estamos revisando.');
      }
      throw err;
    }
    const organization = await Organization.findById(charge.organizationId).select(
      'razonSocial rnc',
    );
    await alertOperators('Hay una transferencia por confirmar', [
      `${organization?.razonSocial ?? 'Una organización'} (${organization?.rnc ?? ''}) informó una transferencia de ${pesos(charge.balance)} para el cobro ${charge.number}.`,
      'Búsquela en el banco y confírmela o recházala desde Facturación → Solicitudes.',
    ]);
    return request;
  }

  const requestOf = async (id: unknown): Promise<TransferRequestDocument> => {
    const request = isValidObjectId(id) ? await TransferRequest.findById(id) : null;
    if (!request) throw new AppError(404, 'NOT_FOUND', 'Solicitud no encontrada.');
    return request;
  };

  const pendingRequestOf = async (id: unknown): Promise<TransferRequestDocument> => {
    const request = await requestOf(id);
    if (request.status !== 'pending') {
      throw new AppError(409, 'CONFLICT', 'Esta transferencia ya fue respondida.');
    }
    return request;
  };

  return {
    instructions,
    quote,

    /**
     * The Organization subscribes to a plan to pay by transfer, from today: the plan is charged in
     * full (nothing is prorated, nothing is credited), the card subscription it had is ended, and
     * the charge is reported as paid for an operator to confirm. It can issue from now on.
     */
    async choose(
      userId: Types.ObjectId,
      request: Pick<StartTransferRequest, 'plan' | 'billingInterval'>,
    ): Promise<OwnTransfer> {
      const organizationId = currentOrganizationId('Paying by transfer');
      const organization = await requireEligible(organizationId);
      if (organization.lock) {
        throw new AppError(
          409,
          'CONFLICT',
          'Su cuenta está bloqueada: escríbanos para resolverlo antes de cambiar de plan.',
        );
      }
      const { plan, billingInterval } = await quote(organizationId, request);

      const terms = termsOf(plan);
      const users = await OrganizationMembership.countDocuments({ organizationId, isActive: true });
      if (terms && users > terms.users) {
        throw new AppError(
          409,
          'CONFLICT',
          `Tiene ${users} usuarios activos y el plan elegido incluye ${terms.users}. Desactive usuarios antes de cambiar.`,
        );
      }

      const actor = userActor(userId);
      if (
        endCardSubscription &&
        (await CollectionMandate.exists({
          organizationId,
          status: { $in: ['pending', 'active', 'past_due'] },
        }))
      ) {
        await endCardSubscription(organizationId, actor);
      }
      const from = { plan: organization.plan, billingInterval: organization.billingInterval };
      // The price it contracted, when it pays for the plan and interval it has (as `quote` said).
      const contracted = contractFor(organization, plan, billingInterval)?.monthlyPrice;
      organization.set({ plan, billingInterval, 'billing.manual': true });
      organization.set('trialEndsAt', undefined);
      // A new cycle starts today, even for the same plan, at the price it contracted or, for a new
      // plan or interval, today's.
      organization.set('contract', {
        monthlyPrice: contracted ?? (await currentPrices())[pricedPlanOf(plan)!],
        startedAt: now(),
      });
      await organization.save();

      const { latest } = await charges.generate(organization, { actor, notify: false });
      if (!latest) throw new AppError(409, 'CONFLICT', 'Su plan no tiene un precio para cobrar.');
      const transfer = await createRequest(latest, userId);
      await mongoose.connection.transaction((session) =>
        recordAudit(
          {
            actor,
            action: 'subscription.transfer_chosen',
            details: { from, to: { plan, billingInterval }, charge: latest.number },
          },
          logger,
          session,
        ),
      );
      return toOwnTransfer(transfer);
    },

    /** The Organization says it paid `chargeId` by transfer: an operator is asked to confirm it. */
    async report(userId: Types.ObjectId, chargeId: string): Promise<OwnTransfer> {
      const organizationId = currentOrganizationId('Paying by transfer');
      const charge = isValidObjectId(chargeId)
        ? await BillingCharge.findOne({ _id: chargeId, organizationId })
        : null;
      if (!charge || charge.status === 'void') {
        throw new AppError(404, 'NOT_FOUND', 'Cobro no encontrado.');
      }
      if (!isTransferCharge(charge.kind)) {
        throw new AppError(409, 'CONFLICT', 'Este cobro se paga con tarjeta.');
      }
      if (charge.balance <= 0) throw new AppError(409, 'CONFLICT', 'Este cobro ya está pagado.');
      if (!(await instructions()).available) {
        throw new AppError(409, 'CONFLICT', 'Las transferencias no están disponibles por ahora.');
      }
      const transfer = await createRequest(charge, userId);
      await mongoose.connection.transaction((session) =>
        recordAudit(
          {
            actor: userActor(userId),
            action: 'subscription.transfer_reported',
            details: { charge: charge.number, amount: charge.balance },
          },
          logger,
          session,
        ),
      );
      return toOwnTransfer(transfer);
    },

    /** What became of the transfers reported for these charges: the latest for each. */
    async latestOf(chargeIds: string[]): Promise<Map<string, OwnTransfer>> {
      const requests = await TransferRequest.find({ chargeId: { $in: chargeIds } }).sort({
        createdAt: 1,
      });
      return new Map(requests.map((request) => [String(request.chargeId), toOwnTransfer(request)]));
    },

    /**
     * An operator found the transfer in the bank: the payment is recorded (which issues its e-CF)
     * against the charge, for what is still owed, and the Organization, unlocked if it was for this
     * charge, carries on.
     */
    async approve(id: string, input: ApproveTransferRequest, by: string) {
      const request = await pendingRequestOf(id);
      const charge = await BillingCharge.findById(request.chargeId);
      if (!charge) throw new AppError(404, 'NOT_FOUND', 'Cobro no encontrado.');
      // Recording the payment settles every transfer waiting on the charge, this one among them.
      return payments.record(
        charge._id,
        {
          amount: charge.balance,
          method: 'transfer',
          reference: input.reference,
          ...(input.paidAt && { paidAt: input.paidAt }),
          ...(input.notes && { notes: input.notes }),
        },
        by,
      );
    },

    /** It is not in the bank: the Organization is told why, and the charge stays owing. */
    async reject(id: string, reason: string, by: string): Promise<TransferRequestDocument> {
      const request = await pendingRequestOf(id);
      const rejected = await TransferRequest.findOneAndUpdate(
        { _id: request._id, status: 'pending' },
        { $set: { status: 'rejected', reason, decidedBy: by, decidedAt: now() } },
        { returnDocument: 'after' },
      );
      if (!rejected) throw new AppError(409, 'CONFLICT', 'Esta transferencia ya fue respondida.');
      const [organization, charge] = await Promise.all([
        Organization.findById(rejected.organizationId),
        BillingCharge.findById(rejected.chargeId),
      ]);
      const to = organization && (await billingRecipient(organization));
      if (to && charge) {
        try {
          const subject = 'No pudimos confirmar su transferencia';
          await emailSender.send(
            brandedEmail(
              to,
              subject,
              {
                preheader: subject,
                heading: subject,
                paragraphs: [
                  `No encontramos la transferencia de ${pesos(rejected.amount)} del cobro ${charge.number}: ${reason}`,
                  `El cobro sigue pendiente y vence el ${dayEs(charge.dueDate)}. Si ya pagó, envíenos el comprobante; si no, realice la transferencia e infórmela de nuevo desde su suscripción.`,
                ],
                action: { label: 'Ver mis cobros', url: `${appOrigin}/suscripcion` },
              },
              appOrigin,
            ),
          );
        } catch (err) {
          logger.warn(
            { err, request: String(rejected._id) },
            'Could not email a rejected transfer',
          );
        }
      }
      return rejected;
    },
  };
}

export type Transfers = ReturnType<typeof createTransfers>;
