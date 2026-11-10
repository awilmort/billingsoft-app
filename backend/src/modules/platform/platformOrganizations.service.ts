import type {
  CreateOrganizationResponse,
  PlatformOrganization,
  Subscription,
  UpdateOrganizationRequest,
  createOrganizationRequestSchema,
} from '@billingsoft/shared';
import mongoose, { Types, type ClientSession } from 'mongoose';
import type { z } from 'zod';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import type { AuthService } from '../auth/auth.service';
import { Organization } from '../organizations/organization.model';
import {
  duplicateOrganizationError,
  inviteAdmin,
  provisionOrganization,
} from '../organizations/provisioning';
import type { Subscriptions } from '../subscriptions/subscriptions.service';
import type { WebhookEmitter } from '../webhooks/webhooks.service';
import { recordPlatformAudit } from './platformAudit';

type CreateOrganizationInput = z.output<typeof createOrganizationRequestSchema>;

/** Fields an operator may change, in the order an audit record lists them. */
const EDITABLE_FIELDS = [
  'razonSocial',
  'plan',
  'billingInterval',
  'address',
  'ambiente',
  'isActive',
  'isPartner',
] as const;

const notFound = () => new AppError(404, 'NOT_FOUND', 'Recurso no encontrado.');

export function toPlatformOrganization(organization: OrganizationDocument): PlatformOrganization {
  return {
    id: String(organization._id),
    razonSocial: organization.razonSocial,
    rnc: organization.rnc,
    plan: organization.plan,
    billingInterval: organization.billingInterval,
    trialEndsAt: organization.trialEndsAt?.toISOString(),
    address: organization.address ?? undefined,
    ambiente: organization.ambiente,
    onboardingStatus: organization.onboardingStatus,
    isActive: organization.isActive,
    isPartner: organization.isPartner,
    partnerId: organization.partnerId ? String(organization.partnerId) : undefined,
    externalRef: organization.externalRef ?? undefined,
    createdAt: organization.createdAt.toISOString(),
  };
}

export interface PlatformOrganizationsDependencies {
  logger: Logger;
  /** Emails a new admin the link to choose their password. */
  auth: Pick<AuthService, 'sendAccountSetup'>;
  /** Tells the Organization's webhook that DGII certified it. */
  events?: WebhookEmitter;
  /** Reads an Organization's plan and usage for the operator who bills it. */
  subscriptions: Pick<Subscriptions, 'current'>;
}

/**
 * The platform console's Organization management (BILLINGSOFT_ARCHITECTURE.md §5.4). Every change
 * runs in explicit platform mode, as one transaction, together with its audit record. There is no
 * delete: retention obligations (§3.8) mean an Organization is only ever deactivated.
 */
export function createPlatformOrganizationsService({
  logger,
  auth,
  events,
  subscriptions,
}: PlatformOrganizationsDependencies) {
  /** Runs `fn` as one transaction, in platform mode attributed to the operator. */
  const asOperator = <T>(
    operatorId: Types.ObjectId,
    reason: string,
    fn: (session: ClientSession) => Promise<T>,
  ): Promise<T> =>
    runAsPlatform({ reason, actor: `platform:${String(operatorId)}`, logger }, () =>
      mongoose.connection.transaction<T>(fn),
    );

  /** The Organization `id` names; 404 for a malformed id exactly as for an unknown one. */
  async function findOrganization(
    id: string,
    session?: ClientSession,
  ): Promise<OrganizationDocument> {
    const organization = Types.ObjectId.isValid(id)
      ? await Organization.findById(id).session(session ?? null)
      : null;
    if (!organization) throw notFound();
    return organization;
  }

  return {
    async list(): Promise<PlatformOrganization[]> {
      const organizations = await Organization.find().sort({ createdAt: -1, _id: -1 });
      return organizations.map(toPlatformOrganization);
    },

    async get(id: string): Promise<PlatformOrganization> {
      return toPlatformOrganization(await findOrganization(id));
    },

    /** The Organization's plan and what it has used of it this month. */
    async subscription(id: string): Promise<Subscription> {
      const organization = await findOrganization(id);
      return runWithTenant(organization._id, () => subscriptions.current());
    },

    /**
     * Provisions an Organization in one step: the Organization (onboarding `pending`), its system
     * roles, and its first admin — an existing user gains the membership, a new one is created —
     * as the Organization's owner. An admin without a password is then emailed the link to choose
     * one.
     */
    async create(
      input: CreateOrganizationInput,
      operatorId: Types.ObjectId,
      now: Date,
    ): Promise<CreateOrganizationResponse> {
      const { admin, ...organizationFields } = input;

      let created: Awaited<ReturnType<typeof provisionOrganization>>;
      try {
        created = await asOperator(operatorId, 'provision an Organization', async (session) => {
          const provisioned = await provisionOrganization(organizationFields, admin, session);
          await recordPlatformAudit(
            {
              actorId: operatorId,
              action: 'organization.create',
              organizationId: provisioned.organization._id,
              details: { ...organizationFields, adminUserId: String(provisioned.adminUserId) },
            },
            logger,
            session,
          );
          return provisioned;
        });
      } catch (err) {
        throw duplicateOrganizationError(err) ?? err;
      }

      return {
        organization: toPlatformOrganization(created.organization),
        admin: await inviteAdmin(auth, created.adminUserId, created.organization, now),
      };
    },

    /**
     * Applies an operator's changes; deactivating (`isActive: false`) is how an Organization is
     * "deleted". Records only the fields that actually changed, with their old and new values.
     */
    async update(
      id: string,
      changes: UpdateOrganizationRequest,
      operatorId: Types.ObjectId,
    ): Promise<PlatformOrganization> {
      const { organization, certified } = await asOperator(
        operatorId,
        'update an Organization',
        async (session) => {
          const current = await findOrganization(id, session);
          const diff: Record<string, { from: unknown; to: unknown }> = {};
          for (const field of EDITABLE_FIELDS) {
            const to = changes[field];
            if (to !== undefined && current[field] !== to) {
              diff[field] = { from: current[field], to };
              current.set(field, to);
            }
          }
          if (changes.trialEndsAt !== undefined) {
            // `null` ends the trial: the Organization has subscribed.
            const from = current.trialEndsAt ?? null;
            const to = changes.trialEndsAt === null ? null : new Date(changes.trialEndsAt);
            if (from?.getTime() !== to?.getTime()) {
              diff.trialEndsAt = { from, to };
              current.set('trialEndsAt', to ?? undefined);
            }
          }
          if (Object.keys(diff).length === 0) return { organization: current, certified: false };

          await current.save({ session });
          await recordPlatformAudit(
            {
              actorId: operatorId,
              action: 'organization.update',
              organizationId: current._id,
              details: diff,
            },
            logger,
            session,
          );
          return { organization: current, certified: diff.ambiente?.to === 'ecf' };
        },
      );
      if (certified) {
        // DGII certified it: its webhook is told.
        await runWithTenant(organization._id, () =>
          events?.emit('organization.certified', { environment: 'ecf' }),
        );
      }
      return toPlatformOrganization(organization);
    },
  };
}

export type PlatformOrganizationsService = ReturnType<typeof createPlatformOrganizationsService>;
