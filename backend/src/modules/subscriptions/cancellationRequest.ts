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
import { Organization } from '../organizations/organization.model';
import { isPrepaid } from './entitlement';

export interface CancellationRequestDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
  issuer?: Pick<IssuerResolver, 'organizationId'>;
}

/**
 * Cancelling for an Organization BillingSoft does not charge by card: a quoted (custom) plan, a
 * partner, one an operator bills by hand. There is no card to stop or term to end by itself, so
 * it asks: the request is kept on the Organization (and shown to the operators), audited, and
 * confirmed by email to it and to whoever the billing settings name, so a person ends its plan and
 * tells it when. It can withdraw the request. An Organization a partner provisioned asks its
 * partner; one that pays by card cancels itself (collections).
 */
export function createCancellationRequests({
  logger,
  now,
  emailSender,
  appOrigin,
  issuer,
}: CancellationRequestDependencies) {
  const organizationId = () => currentOrganizationId('Asking to cancel the subscription');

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
      logger.warn({ err }, 'Could not email about a cancellation request');
    }
  }

  return {
    /** The Organization asks to cancel. Asking again changes nothing. */
    async request(actorId: Types.ObjectId): Promise<void> {
      const organization = await findOrganization();
      const issuerId = await issuer?.organizationId();
      if (issuerId && String(organization._id) === issuerId) {
        throw new AppError(403, 'FORBIDDEN', 'Esta organización no tiene una suscripción.');
      }
      if (organization.partnerId) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'Su plan lo gestiona su proveedor: pídale a él que lo cancele.',
        );
      }
      if (isPrepaid(organization, issuerId)) {
        throw new AppError(
          409,
          'CONFLICT',
          'Su suscripción se cancela desde el botón «Cancelar suscripción».',
        );
      }
      if (organization.cancellationRequest) return;

      const requestedAt = now();
      await mongoose.connection.transaction(async (session) => {
        organization.set('cancellationRequest', { requestedAt, requestedBy: actorId });
        await organization.save({ session });
        await recordAudit(
          { actor: userActor(actorId), action: 'subscription.cancellation_requested' },
          logger,
          session,
        );
      });
      logger.info(
        { audit: 'subscription.cancellation_requested', organization: String(organization._id) },
        'Subscription',
      );

      await send(await billingRecipient(organization), 'Recibimos su solicitud de cancelación', [
        `Recibimos la solicitud de cancelar el plan de ${organization.razonSocial}. Una persona de BillingSoft la revisará y le confirmará la fecha en que termina, normalmente al cierre del período que ya está en curso.`,
        'Las transacciones adicionales que haya emitido y que aún no se hayan cobrado se cobrarán en un último cobro.',
        'Mientras tanto su plan sigue funcionando. Si cambia de opinión, puede retirar la solicitud desde su panel.',
      ]);
      const { notifyEmail } = await getBillingSettings();
      await send(notifyEmail ?? undefined, 'Una organización pidió cancelar su plan', [
        `${organization.razonSocial} (${organization.rnc}) pidió cancelar su plan ${organization.plan}.`,
        'Está en Facturación → Organizaciones. Termine su plan, deje de cobrarle y confírmele la fecha.',
      ]);
    },

    /** The Organization takes the request back. */
    async withdraw(actorId: Types.ObjectId): Promise<void> {
      const organization = await findOrganization();
      if (!organization.cancellationRequest) return;
      await Organization.updateOne(
        { _id: organization._id },
        { $unset: { cancellationRequest: 1 } },
      );
      logger.info(
        {
          audit: 'subscription.cancellation_withdrawn',
          organization: String(organization._id),
          actor: userActor(actorId),
        },
        'Subscription',
      );
    },
  };
}

export type CancellationRequests = ReturnType<typeof createCancellationRequests>;
