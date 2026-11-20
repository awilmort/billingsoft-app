import {
  PARTNER_TRIAL_MAX_DOCUMENTS,
  PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT,
  PARTNER_TRIAL_MAX_TENANTS,
  type DgiiEnvironment,
} from '@billingsoft/shared';
import type { ClientSession, Types } from 'mongoose';
import { addDays, dominicanDate, dominicanMidnight } from '../../lib/dominicanTime';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { Organization } from '../organizations/organization.model';
import { isPartnerPlan } from '../organizations/apiAccess';
import { COUNTED_ENVIRONMENTS } from './billing';
import { transactionsByOrganization } from './usage';

/**
 * A partner's trial (shared `prepaid.ts`): a date on the partner (`trialEndsAt`) that its customers
 * share. While it lasts the partner may have a few customers and issue a few documents to
 * production, to try the integration; when it ends unpaid, the partner and its customers are
 * locked until the partner starts paying (which ends the trial at once). Documents issued to the
 * test and certification environments are never limited.
 */

export interface PartnerTrialState {
  partner: OrganizationDocument;
  /** Which side of the partner the asking Organization is. */
  role: 'partner' | 'tenant';
  endsAt: Date;
  /** The trial has run out without the partner starting to pay. */
  ended: boolean;
}

export type PartnerTrialVerdict = 'ended' | 'tenant_documents' | 'partner_documents' | null;

/**
 * What a partner's trial allows for one more document to production, given how many the
 * Organization asking (`own`) has issued: the partner its own limit, a customer its own, apart.
 * Pure, so each rule is tested on its own.
 */
export function documentVerdict(input: {
  ended: boolean;
  role: 'partner' | 'tenant';
  own: number;
}): PartnerTrialVerdict {
  if (input.ended) return 'ended';
  if (input.role === 'partner') {
    return input.own >= PARTNER_TRIAL_MAX_DOCUMENTS ? 'partner_documents' : null;
  }
  return input.own >= PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT ? 'tenant_documents' : null;
}

export const PARTNER_TRIAL_MESSAGES = {
  partnerEnded:
    'La prueba gratuita de su organización terminó. Empiece a pagar para seguir emitiendo comprobantes y para que sus clientes puedan seguir emitiendo: sus documentos y sus datos siguen disponibles.',
  tenantEnded:
    'La prueba gratuita de su proveedor terminó. Su proveedor debe empezar a pagar para que usted pueda seguir emitiendo comprobantes: sus documentos y sus datos siguen disponibles.',
  tenantDocuments: `Alcanzó los ${PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT} documentos que cada cliente puede emitir a producción durante la prueba de su proveedor. Su proveedor puede empezar a pagar para quitar este límite.`,
  partnerDocuments: `Alcanzó los ${PARTNER_TRIAL_MAX_DOCUMENTS} documentos que puede emitir a producción durante la prueba. Empiece a pagar para quitar este límite.`,
  tenants: `La prueba incluye hasta ${PARTNER_TRIAL_MAX_TENANTS} clientes. Empiece a pagar para agregar más.`,
  tenantsEnded: 'La prueba gratuita terminó. Empiece a pagar para seguir agregando clientes.',
};

/**
 * The partner's trial ended because it started to pay: its customers' plans begin to be charged to
 * it from that moment, not from the day each was added during a trial that cost nothing.
 */
export async function startCustomerContracts(
  partnerId: Types.ObjectId,
  at: Date,
  session: ClientSession,
): Promise<void> {
  await Organization.updateMany(
    { partnerId, isActive: true, contract: { $exists: true } },
    { $set: { 'contract.startedAt': at } },
    { session },
  );
}

export interface PartnerTrialDependencies {
  logger: Logger;
  now: () => Date;
}

export function createPartnerTrial({ logger, now }: PartnerTrialDependencies) {
  /** The partner's trial that applies to `organization`, if one does. */
  async function of(
    organization: Pick<OrganizationDocument, '_id' | 'plan' | 'partnerId'> &
      Partial<Pick<OrganizationDocument, 'trialEndsAt'>>,
  ): Promise<PartnerTrialState | null> {
    let partner: OrganizationDocument | null = null;
    let role: 'partner' | 'tenant';
    if (organization.partnerId) {
      role = 'tenant';
      partner = await Organization.findById(organization.partnerId);
    } else if (isPartnerPlan(organization.plan)) {
      role = 'partner';
      partner = await Organization.findById(organization._id);
    } else {
      return null;
    }
    if (!partner?.trialEndsAt) return null;
    return { partner, role, endsAt: partner.trialEndsAt, ended: now() >= partner.trialEndsAt };
  }

  /**
   * The production documents `organizationId` has issued so far: the trial is short and its
   * Organizations new, so everything issued counts, whenever.
   */
  async function issued(organizationId: Types.ObjectId): Promise<number> {
    const counts = await transactionsByOrganization(
      [organizationId],
      { start: new Date(0), end: dominicanMidnight(addDays(dominicanDate(now()), 2)) },
      {
        reason: 'count the documents issued during a partner’s trial',
        actor: 'system:partner-trial',
        logger,
      },
    );
    return counts.get(String(organizationId)) ?? 0;
  }

  return {
    of,
    issued,

    /** What a partner has used of its trial: its own documents, and its active customers. */
    async usage(partner: Pick<OrganizationDocument, '_id'>) {
      return {
        documents: await issued(partner._id),
        customers: await Organization.countDocuments({ partnerId: partner._id, isActive: true }),
      };
    },

    /**
     * Whether `organization` may issue a document to `environment` under a partner's trial. Throws
     * `PAYMENT_REQUIRED` once the trial ended unpaid and `QUOTA_EXCEEDED` at a limit (HTTP 402);
     * does nothing for an Organization the trial does not concern.
     */
    async check(
      organization: Pick<OrganizationDocument, '_id' | 'plan' | 'partnerId'>,
      environment: DgiiEnvironment,
    ): Promise<void> {
      const state = await of(organization);
      if (!state) return;
      if (!state.ended && !COUNTED_ENVIRONMENTS.includes(environment)) return;
      const verdict = documentVerdict({
        ended: state.ended,
        role: state.role,
        own: state.ended ? 0 : await issued(organization._id),
      });
      if (verdict === 'ended') {
        throw new AppError(
          402,
          'PAYMENT_REQUIRED',
          state.role === 'partner'
            ? PARTNER_TRIAL_MESSAGES.partnerEnded
            : PARTNER_TRIAL_MESSAGES.tenantEnded,
        );
      }
      if (verdict === 'tenant_documents') {
        throw new AppError(402, 'QUOTA_EXCEEDED', PARTNER_TRIAL_MESSAGES.tenantDocuments);
      }
      if (verdict === 'partner_documents') {
        throw new AppError(402, 'QUOTA_EXCEEDED', PARTNER_TRIAL_MESSAGES.partnerDocuments);
      }
    },

    /** Whether a partner may add a customer: refused at the trial's limit, or once it has ended. */
    async assertCanAddCustomer(
      partner: Pick<OrganizationDocument, '_id' | 'trialEndsAt'>,
    ): Promise<void> {
      if (!partner.trialEndsAt) return;
      if (now() >= partner.trialEndsAt) {
        throw new AppError(402, 'PAYMENT_REQUIRED', PARTNER_TRIAL_MESSAGES.tenantsEnded);
      }
      const active = await Organization.countDocuments({ partnerId: partner._id, isActive: true });
      if (active >= PARTNER_TRIAL_MAX_TENANTS) {
        throw new AppError(402, 'QUOTA_EXCEEDED', PARTNER_TRIAL_MESSAGES.tenants);
      }
    },
  };
}

export type PartnerTrial = ReturnType<typeof createPartnerTrial>;
