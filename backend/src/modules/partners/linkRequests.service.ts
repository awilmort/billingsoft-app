import {
  LINK_REQUEST_DAYS,
  PARTNER_PLAN_ID,
  pricedPlanOf,
  type CreateLinkRequest,
  type LinkRequest,
  type OrganizationProvider,
} from '@billingsoft/shared';
import mongoose, { isValidObjectId, type ClientSession, type Types } from 'mongoose';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { currentOrganizationId, runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { ApiClient } from '../apiClients/apiClient.model';
import { recordAudit, type AuditEntry } from '../audit/audit';
import type { IssuerResolver } from '../billing/issuer';
import type { PartnerCustomers } from '../billing/partnerCustomers';
import { currentPrice } from '../billing/planPrices';
import { ownerEmails } from '../billing/recipient';
import { EmbedSession } from '../embed/embedSession.model';
import { Organization } from '../organizations/organization.model';
import { duplicateOrganizationError } from '../organizations/provisioning';
import { graceEnd } from '../subscriptions/entitlement';
import { createPartnerTrial } from '../subscriptions/partnerTrial';
import { WebhookEndpoint } from '../webhooks/webhook.model';
import { LinkRequestModel, type LinkRequestDocument } from './linkRequest.model';

const DAY_MS = 86_400_000;

export interface LinkRequestsDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
  issuer: Pick<IssuerResolver, 'organizationId'>;
  /** Charges the partner for the customer it gains, and tells it. */
  billing: Pick<PartnerCustomers, 'added'>;
  /** Ends what charges the Organization itself, since its partner pays from then on. */
  collections: { handToPartner(organizationId: Types.ObjectId): Promise<void> };
}

const conflict = (message: string) => new AppError(409, 'CONFLICT', message);

/**
 * Linking an Organization that already exists to a partner (BILLINGSOFT_ARCHITECTURE.md §6.4): the
 * partner asks, naming its RNC, and the Organization's owner approves it signed in to BillingSoft.
 * The Organization keeps everything (users, certificate, certification, sequences, documents). Its
 * partner acts for it and pays its plan from the end of the term already paid. Either side can end
 * the link. What each one does is audited in both trails.
 */
export function createLinkRequests({
  logger,
  now,
  emailSender,
  appOrigin,
  issuer,
  billing,
  collections,
}: LinkRequestsDependencies) {
  const partnerTrial = createPartnerTrial({ logger, now });

  const isOpen = (request: LinkRequestDocument) =>
    request.status === 'pending' && request.expiresAt > now();

  const present = (request: LinkRequestDocument): LinkRequest => ({
    id: String(request._id),
    rnc: request.rnc,
    externalRef: request.externalRef,
    status: request.status === 'pending' && !isOpen(request) ? 'expired' : request.status,
    requestedAt: request.createdAt.toISOString(),
    expiresAt: request.expiresAt.toISOString(),
    ...(request.status === 'approved' && { organizationId: String(request.organizationId) }),
  });

  async function send(to: string | undefined, subject: string, paragraphs: string[], page = '') {
    if (!to) return;
    try {
      await emailSender.send(
        brandedEmail(
          to,
          subject,
          {
            preheader: subject,
            heading: subject,
            paragraphs,
            ...(page && { action: { label: 'Abrir BillingSoft', url: `${appOrigin}${page}` } }),
          },
          appOrigin,
        ),
      );
    } catch (err) {
      logger.warn({ err }, 'Could not email about a provider link');
    }
  }

  const ownerEmail = async (id: Types.ObjectId) => (await ownerEmails([id])).get(String(id));

  const audit = (organizationId: Types.ObjectId, entry: AuditEntry, session: ClientSession) =>
    runWithTenant(organizationId, () => recordAudit(entry, logger, session));

  /** Refuses what cannot be a partner's customer, or not yet. */
  async function assertLinkable(organization: OrganizationDocument, partnerId: Types.ObjectId) {
    if (organization.partnerId?.equals(partnerId)) {
      throw conflict('Esta organización ya está vinculada a su cuenta.');
    }
    if (organization.partnerId) {
      throw conflict(
        'Esta organización está vinculada a otro proveedor. Su dueño debe desvincularla primero.',
      );
    }
    const issuerId = await issuer.organizationId();
    if (organization.plan === PARTNER_PLAN_ID || String(organization._id) === issuerId) {
      throw conflict('Esta organización no se puede vincular a un proveedor.');
    }
    if (organization.lock) {
      throw conflict(
        'Esta organización está bloqueada en BillingSoft. Resuelva el bloqueo antes de vincularla.',
      );
    }
  }

  /** The request `id` made to the current Organization, still open to an answer. */
  async function pendingFor(
    id: string,
    organizationId: Types.ObjectId,
  ): Promise<LinkRequestDocument> {
    const request = isValidObjectId(id)
      ? await LinkRequestModel.findOne({ _id: id, organizationId })
      : null;
    if (!request) throw new AppError(404, 'NOT_FOUND', 'Solicitud no encontrada.');
    if (!isOpen(request)) throw conflict('Esta solicitud ya no está pendiente.');
    return request;
  }

  /** What acted for the Organization under its former arrangement stops with it. */
  async function endAccess(organizationId: Types.ObjectId, session: ClientSession): Promise<void> {
    await runWithTenant(organizationId, () => WebhookEndpoint.deleteMany({}, { session }));
    await EmbedSession.deleteMany({ organizationId }, { session });
  }

  /** Ends the link of `organization`, whoever asks, and leaves it as an Organization of its own. */
  async function unlink(organization: OrganizationDocument, actor: string): Promise<void> {
    const partnerId = organization.partnerId!;
    const at = now();
    const details = { id: String(organization._id), rnc: organization.rnc };
    await runAsPlatform({ reason: 'unlink an Organization from its partner', actor, logger }, () =>
      mongoose.connection.transaction(async (session) => {
        const { contract, pendingProration, term } = organization;
        organization.set('partnerId', undefined, { overwriteImmutable: true });
        organization.set('externalRef', undefined, { overwriteImmutable: true });
        organization.set('linkedAt', undefined);
        organization.set('billableSince', undefined);
        if (pendingProration) {
          const owed = pendingProration.since <= at;
          if (owed) organization.set('pendingProration.payerId', partnerId);
          else organization.set('pendingProration', undefined);
        }
        // A contract of its own from today: the partner's ends, and what it owes of it is settled.
        if (contract) organization.set('contract.startedAt', at);
        if (!term || term.paidThrough <= at) organization.set('paymentGraceUntil', graceEnd(at));
        await organization.save({ session });
        await endAccess(organization._id, session);
        await audit(
          partnerId,
          { actor, action: 'partner.organization_unlinked', details },
          session,
        );
        await audit(
          organization._id,
          { actor, action: 'provider.unlinked', details: { partnerId: String(partnerId) } },
          session,
        );
      }),
    );
  }

  return {
    // ─── The partner ────────────────────────────────────────────────────────────

    /** Asks the owner of the Organization with `rnc`. Asking again renews the request. */
    async create({ rnc, externalRef }: CreateLinkRequest, actor: string): Promise<LinkRequest> {
      const partnerId = currentOrganizationId('Asking to manage an Organization');
      const [partner, organization] = await Promise.all([
        Organization.findById(partnerId),
        Organization.findOne({ rnc, isActive: true, sandbox: { $ne: true } }),
      ]);
      if (!organization) {
        throw new AppError(404, 'NOT_FOUND', 'No hay una organización activa con ese RNC.');
      }
      await assertLinkable(organization, partnerId);
      if (await Organization.exists({ partnerId, externalRef })) {
        throw conflict('Ya existe una organización con ese identificador.');
      }
      const to = await ownerEmail(organization._id);
      if (!to)
        throw conflict('Esta organización no tiene un dueño que pueda aprobar la solicitud.');

      const request = await mongoose.connection.transaction(async (session) => {
        const saved = await LinkRequestModel.findOneAndUpdate(
          { organizationId: organization._id, partnerId, status: 'pending' },
          {
            $set: {
              rnc,
              externalRef,
              requestedBy: actor,
              expiresAt: new Date(now().getTime() + LINK_REQUEST_DAYS * DAY_MS),
            },
          },
          { upsert: true, returnDocument: 'after', session },
        );
        await recordAudit(
          { actor, action: 'partner.link_requested', details: { rnc, externalRef } },
          logger,
          session,
        );
        return saved;
      });
      await send(
        to,
        `${partner!.razonSocial} pide gestionar su facturación electrónica`,
        [
          `${partner!.razonSocial} pide vincular la cuenta de BillingSoft de ${organization.razonSocial} (RNC ${rnc}) para emitir sus comprobantes desde su sistema.`,
          `Si usted lo solicitó, entre a BillingSoft, abra Suscripción y apruebe la solicitud. Vence en ${LINK_REQUEST_DAYS} días.`,
          'Si no la reconoce, recházela o ignore este mensaje: nada cambia sin su aprobación.',
        ],
        '/suscripcion#proveedor',
      );
      return present(request);
    },

    async get(id: string): Promise<LinkRequest> {
      const partnerId = currentOrganizationId('Reading a link request');
      const request = isValidObjectId(id)
        ? await LinkRequestModel.findOne({ _id: id, partnerId })
        : null;
      if (!request) throw new AppError(404, 'NOT_FOUND', 'Link request not found.');
      return present(request);
    },

    async cancel(id: string, actor: string): Promise<void> {
      const partnerId = currentOrganizationId('Cancelling a link request');
      const request = isValidObjectId(id)
        ? await LinkRequestModel.findOne({ _id: id, partnerId })
        : null;
      if (!request) throw new AppError(404, 'NOT_FOUND', 'Link request not found.');
      if (request.status !== 'pending') throw conflict('Esta solicitud ya fue respondida.');
      await mongoose.connection.transaction(async (session) => {
        request.set({ status: 'canceled', decidedAt: now(), decidedBy: actor });
        await request.save({ session });
        await recordAudit(
          { actor, action: 'partner.link_canceled', details: { rnc: request.rnc } },
          logger,
          session,
        );
      });
    },

    /** The partner stops managing an Organization that existed before it. */
    async release(id: string, actor: string): Promise<void> {
      const partnerId = currentOrganizationId('Unlinking an Organization');
      const organization = isValidObjectId(id)
        ? await Organization.findOne({ _id: id, partnerId })
        : null;
      if (!organization) throw new AppError(404, 'NOT_FOUND', 'Organization not found.');
      if (!organization.linkedAt) {
        throw conflict('Solo se desvincula una organización que ya existía. Desactive esta.');
      }
      const partner = await Organization.findById(partnerId);
      await unlink(organization, actor);
      await send(
        await ownerEmail(organization._id),
        `${partner!.razonSocial} dejó de gestionar su facturación electrónica`,
        [
          `La cuenta de ${organization.razonSocial} vuelve a ser suya: entre a BillingSoft para emitir y para elegir cómo pagar su plan.`,
          'Sus comprobantes, su certificado y sus secuencias siguen en su cuenta.',
        ],
        '/suscripcion',
      );
    },

    // ─── The Organization ───────────────────────────────────────────────────────

    /** The provider the current Organization has and those that ask to be it. */
    async provider(canDecide: boolean): Promise<OrganizationProvider> {
      const organizationId = currentOrganizationId('Reading the provider');
      const [organization, pending, keys, webhook] = await Promise.all([
        Organization.findById(organizationId),
        LinkRequestModel.find({
          organizationId,
          status: 'pending',
          expiresAt: { $gt: now() },
        }).sort({ createdAt: -1 }),
        ApiClient.exists({ organizationId, isActive: true }),
        WebhookEndpoint.exists({}),
      ]);
      if (!organization) throw new Error(`Organization ${String(organizationId)} not found`);
      const linked = organization.linkedAt ? organization.partnerId : undefined;
      const names = new Map(
        (
          await Organization.find({
            _id: {
              $in: [...pending.map((request) => request.partnerId), ...(linked ? [linked] : [])],
            },
          }).select('razonSocial')
        ).map((partner) => [String(partner._id), partner.razonSocial]),
      );
      const paidThrough = organization.term?.paidThrough;
      return {
        provider: linked
          ? { name: names.get(String(linked))!, since: organization.linkedAt!.toISOString() }
          : null,
        requests: organization.partnerId
          ? []
          : pending.map((request) => ({
              id: String(request._id),
              provider: names.get(String(request.partnerId))!,
              requestedAt: request.createdAt.toISOString(),
              expiresAt: request.expiresAt.toISOString(),
            })),
        paidThrough: paidThrough && paidThrough > now() ? paidThrough.toISOString() : null,
        usesApi: Boolean(keys || webhook),
        canDecide,
      };
    },

    /** The owner links the Organization to the partner that asked. */
    async approve(id: string, actor: string): Promise<void> {
      const organizationId = currentOrganizationId('Approving a provider');
      const request = await pendingFor(id, organizationId);
      const [organization, partner] = await Promise.all([
        Organization.findById(organizationId),
        Organization.findOne({ _id: request.partnerId, plan: PARTNER_PLAN_ID, isActive: true }),
      ]);
      if (!partner) throw conflict('Este proveedor ya no puede gestionar organizaciones.');
      await assertLinkable(organization!, partner._id);
      await partnerTrial.assertCanAddCustomer(partner);
      const priced = pricedPlanOf(organization!.plan);
      const listPrice = priced && (await currentPrice(priced));

      // The card first: should it fail, nothing is linked and the owner tries again.
      await collections.handToPartner(organizationId);
      const at = now();
      try {
        await runAsPlatform({ reason: 'link an Organization to a partner', actor, logger }, () =>
          mongoose.connection.transaction(async (session) => {
            const { contract, term } = organization!;
            organization!.set('partnerId', partner._id, { overwriteImmutable: true });
            organization!.set('externalRef', request.externalRef, { overwriteImmutable: true });
            organization!.set('linkedAt', at);
            organization!.set(
              'billableSince',
              term && term.paidThrough > at ? term.paidThrough : at,
            );
            organization!.set('billingInterval', 'monthly');
            if (contract || listPrice) {
              organization!.set('contract', {
                monthlyPrice: contract?.monthlyPrice ?? listPrice,
                ...(contract?.transactions && { transactions: contract.transactions }),
                startedAt: at,
              });
            }
            for (const field of [
              'discount',
              'trialEndsAt',
              'paymentGraceUntil',
              'renewalNotice',
              'cancellationRequest',
              'customPlanRequest',
              'billing.manual',
            ]) {
              organization!.set(field, undefined);
            }
            await organization!.save({ session });
            await endAccess(organizationId, session);

            const decided = { decidedAt: at, decidedBy: actor };
            const { modifiedCount } = await LinkRequestModel.updateOne(
              { _id: request._id, status: 'pending' },
              { $set: { status: 'approved', ...decided } },
              { session },
            );
            if (modifiedCount === 0) throw conflict('Esta solicitud ya no está pendiente.');
            await LinkRequestModel.updateMany(
              { organizationId, status: 'pending' },
              { $set: { status: 'rejected', ...decided } },
              { session },
            );
            await audit(
              partner._id,
              {
                actor,
                action: 'partner.organization_linked',
                details: {
                  id: String(organizationId),
                  externalRef: request.externalRef,
                  rnc: request.rnc,
                },
              },
              session,
            );
            await audit(
              organizationId,
              { actor, action: 'provider.linked', details: { partnerId: String(partner._id) } },
              session,
            );
          }),
        );
      } catch (err) {
        throw duplicateOrganizationError(err) ?? err;
      }
      await billing.added(organizationId);
    },

    async reject(id: string, actor: string): Promise<void> {
      const organizationId = currentOrganizationId('Rejecting a provider');
      const request = await pendingFor(id, organizationId);
      await mongoose.connection.transaction(async (session) => {
        request.set({ status: 'rejected', decidedAt: now(), decidedBy: actor });
        await request.save({ session });
        await recordAudit(
          {
            actor,
            action: 'provider.request_rejected',
            details: { partnerId: String(request.partnerId) },
          },
          logger,
          session,
        );
      });
    },

    /** The owner ends the link with its provider. */
    async leave(actor: string): Promise<void> {
      const organization = await Organization.findById(
        currentOrganizationId('Leaving the provider'),
      );
      if (!organization?.partnerId || !organization.linkedAt) {
        throw conflict('Su organización no está vinculada a un proveedor.');
      }
      const partnerId = organization.partnerId;
      await unlink(organization, actor);
      await send(
        await ownerEmail(partnerId),
        `${organization.razonSocial} se desvinculó de su cuenta`,
        [
          `La organización ${organization.razonSocial} (RNC ${organization.rnc}) terminó el vínculo: su sistema ya no puede emitir por ella.`,
          'Los días y las transacciones adicionales que tuvo con usted se incluyen en su próximo cobro.',
        ],
      );
    },
  };
}

export type LinkRequests = ReturnType<typeof createLinkRequests>;
