import mongoose, { type Types } from 'mongoose';
import { userActor } from '../../lib/actor';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import type { IssuerResolver } from '../billing/issuer';
import { billingRecipient } from '../billing/recipient';
import { getBillingSettings } from '../billing/settings';
import { isPartnerPlan } from '../organizations/apiAccess';
import { Organization } from '../organizations/organization.model';

export interface CustomPlanRequestDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
  issuer?: Pick<IssuerResolver, 'organizationId'>;
}

/**
 * An Organization asks for a custom plan (shared `plans.ts`, "Custom plans"): one sized for a
 * volume the largest plan does not cover. A custom plan is a contract, charged by bank transfer, so
 * it is not bought in the app: the request is kept on the Organization (and shown to the
 * operators), audited, and confirmed by email to it and to whoever the billing settings name, and
 * an operator answers it by assigning the plan or declining. Asking again changes the size
 * asked for; it can withdraw the request. An Organization a partner provisioned asks its partner,
 * who offers the plan through the API.
 */
export function createCustomPlanRequests({
  logger,
  now,
  emailSender,
  appOrigin,
  issuer,
}: CustomPlanRequestDependencies) {
  const organizationId = () => currentOrganizationId('Asking for a custom plan');

  async function findOrganization() {
    const organization = await Organization.findById(organizationId());
    if (!organization) throw new Error(`Organization ${String(organizationId())} not found`);
    return organization;
  }

  async function send(to: string | undefined, subject: string, paragraphs: string[]) {
    if (!to) return;
    try {
      await emailSender.send(
        brandedEmail(to, subject, { preheader: subject, heading: subject, paragraphs }, appOrigin),
      );
    } catch (err) {
      logger.warn({ err }, 'Could not email about a custom plan request');
    }
  }

  return {
    /** The Organization asks for a custom plan of `transactions` a month. */
    async request(actorId: Types.ObjectId, transactions: number): Promise<void> {
      const organization = await findOrganization();
      const issuerId = await issuer?.organizationId();
      if (issuerId && String(organization._id) === issuerId) {
        throw new AppError(403, 'FORBIDDEN', 'Esta organización no tiene una suscripción.');
      }
      if (organization.partnerId) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'Su plan lo gestiona su proveedor: pídale a él un plan personalizado.',
        );
      }
      if (isPartnerPlan(organization.plan)) {
        throw new AppError(403, 'FORBIDDEN', 'Su plan es de socio: escríbanos para cambiarlo.');
      }
      if (organization.contract?.transactions === transactions) {
        throw new AppError(
          409,
          'CONFLICT',
          'Ya tiene un plan personalizado de esas transacciones al mes.',
          { transactions: 'Ya tiene un plan personalizado de esas transacciones al mes.' },
        );
      }
      if (organization.customPlanRequest?.transactions === transactions) return;

      const requestedAt = now();
      await mongoose.connection.transaction(async (session) => {
        organization.set('customPlanRequest', { transactions, requestedAt, requestedBy: actorId });
        await organization.save({ session });
        await recordAudit(
          {
            actor: userActor(actorId),
            action: 'subscription.custom_plan_requested',
            details: { transactions },
          },
          logger,
          session,
        );
      });

      await send(
        await billingRecipient(organization),
        'Recibimos su solicitud de plan personalizado',
        [
          `Recibimos la solicitud de un plan de ${transactions.toLocaleString('es-DO')} transacciones al mes para ${organization.razonSocial}. Una persona de BillingSoft la revisará y le escribirá con el precio y la fecha en que empieza.`,
          'Mientras tanto su plan actual sigue funcionando. Si cambia de opinión, puede retirar la solicitud desde su panel.',
        ],
      );
      const { notifyEmail } = await getBillingSettings();
      await send(notifyEmail ?? undefined, 'Una organización pidió un plan personalizado', [
        `${organization.razonSocial} (${organization.rnc}) pidió un plan personalizado de ${transactions.toLocaleString('es-DO')} transacciones al mes.`,
        'Está en Facturación → Organizaciones. Asígnele el plan con ese tamaño, o recházelo, y confírmele la fecha en que empieza.',
      ]);
    },

    /** The Organization takes the request back. */
    async withdraw(actorId: Types.ObjectId): Promise<void> {
      const organization = await findOrganization();
      if (!organization.customPlanRequest) return;
      await Organization.updateOne({ _id: organization._id }, { $unset: { customPlanRequest: 1 } });
      logger.info(
        {
          audit: 'subscription.custom_plan_withdrawn',
          organization: String(organization._id),
          actor: userActor(actorId),
        },
        'Subscription',
      );
    },
  };
}

export type CustomPlanRequests = ReturnType<typeof createCustomPlanRequests>;
