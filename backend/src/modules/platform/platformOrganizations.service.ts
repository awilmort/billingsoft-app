import type {
  CreateOrganizationResponse,
  PlatformOrganization,
  UpdateOrganizationRequest,
  createOrganizationRequestSchema,
} from '@billingsoft/shared';
import mongoose, { mongo, Types, type ClientSession } from 'mongoose';
import type { z } from 'zod';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { runAsPlatform } from '../../tenancy/tenantContext';
import type { AuthService } from '../auth/auth.service';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { Role, SYSTEM_ROLES } from '../roles/role.model';
import { User } from '../users/user.model';
import { recordPlatformAudit } from './platformAudit';

type CreateOrganizationInput = z.output<typeof createOrganizationRequestSchema>;

/** Fields an operator may change, in the order an audit record lists them. */
const EDITABLE_FIELDS = ['razonSocial', 'plan', 'address', 'ambiente', 'isActive'] as const;

const notFound = () => new AppError(404, 'NOT_FOUND', 'Recurso no encontrado.');

export function toPlatformOrganization(organization: OrganizationDocument): PlatformOrganization {
  return {
    id: String(organization._id),
    razonSocial: organization.razonSocial,
    rnc: organization.rnc,
    plan: organization.plan,
    address: organization.address ?? undefined,
    ambiente: organization.ambiente,
    onboardingStatus: organization.onboardingStatus,
    isActive: organization.isActive,
    createdAt: organization.createdAt.toISOString(),
  };
}

function isDuplicateRnc(err: unknown): boolean {
  return (
    err instanceof mongo.MongoServerError &&
    err.code === 11000 &&
    'rnc' in ((err.keyPattern as Record<string, unknown> | undefined) ?? {})
  );
}

export interface PlatformOrganizationsDependencies {
  logger: Logger;
  /** Emails a new admin the link to choose their password. */
  auth: Pick<AuthService, 'sendAccountSetup'>;
}

/**
 * The platform console's Organization management (BILLINGSOFT_ARCHITECTURE.md §5.4). Every change
 * runs in explicit platform mode, as one transaction, together with its audit record. There is no
 * delete: retention obligations (§3.8) mean an Organization is only ever deactivated.
 */
export function createPlatformOrganizationsService({
  logger,
  auth,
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

      let created: { organization: OrganizationDocument; adminUserId: Types.ObjectId };
      try {
        created = await asOperator(operatorId, 'provision an Organization', async (session) => {
          let user = await User.findOne({ email: admin.email }).session(session);
          if (user && !user.isActive) {
            throw new AppError(
              409,
              'CONFLICT',
              'El usuario administrador indicado está desactivado.',
              { 'admin.email': 'Este usuario está desactivado.' },
            );
          }
          user ??= (await User.create([admin], { session }))[0]!;

          const [organization] = await Organization.create([organizationFields], { session });
          const [adminRole] = await Role.create(
            [SYSTEM_ROLES.admin, SYSTEM_ROLES.staff].map((role) => ({
              ...role,
              permissions: [...role.permissions],
              isSystem: true,
              organizationId: organization!._id,
            })),
            { session, ordered: true },
          );
          await OrganizationMembership.create(
            [
              {
                userId: user._id,
                organizationId: organization!._id,
                roleId: adminRole!._id,
                isOrgOwner: true,
              },
            ],
            { session },
          );
          await recordPlatformAudit(
            {
              actorId: operatorId,
              action: 'organization.create',
              organizationId: organization!._id,
              details: { ...organizationFields, adminUserId: String(user._id) },
            },
            logger,
            session,
          );
          return { organization: organization!, adminUserId: user._id };
        });
      } catch (err) {
        if (isDuplicateRnc(err)) {
          throw new AppError(409, 'CONFLICT', 'Ya existe una organización con ese RNC.', {
            rnc: 'Ya existe una organización con ese RNC.',
          });
        }
        throw err;
      }

      const adminUser = await User.findById(created.adminUserId).select('+passwordHash');
      const invited = !adminUser!.passwordHash;
      if (invited) {
        await auth.sendAccountSetup(adminUser!, created.organization.razonSocial, now);
      }
      return {
        organization: toPlatformOrganization(created.organization),
        admin: { email: adminUser!.email, invited },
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
      const organization = await asOperator(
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
          if (Object.keys(diff).length === 0) return current;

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
          return current;
        },
      );
      return toPlatformOrganization(organization);
    },
  };
}

export type PlatformOrganizationsService = ReturnType<typeof createPlatformOrganizationsService>;
