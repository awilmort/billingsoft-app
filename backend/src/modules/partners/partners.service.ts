import {
  certificationStatusOf,
  type CreatePartnerOrganizationRequest,
  type CreatePartnerOrganizationResponse,
  type PartnerOrganization,
  type PartnerOrganizationListResponse,
  type UpdatePartnerOrganizationRequest,
} from '@billingsoft/shared';
import mongoose, { isValidObjectId, type Types } from 'mongoose';
import { apiClientActor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { pageWindow } from '../../lib/pagination';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { currentOrganizationId, runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import type { AuthService } from '../auth/auth.service';
import { Organization } from '../organizations/organization.model';
import { createPartnerTrial } from '../subscriptions/partnerTrial';
import {
  duplicateOrganizationError,
  inviteAdmin,
  provisionOrganization,
} from '../organizations/provisioning';

export const PARTNER_PAGE_SIZE = 25;

/** The fields a partner may change of a customer, in the order an audit record lists them. */
const EDITABLE_FIELDS = ['razonSocial', 'address', 'plan', 'isActive'] as const;

export function toPartnerOrganization(organization: OrganizationDocument): PartnerOrganization {
  return {
    id: String(organization._id),
    externalRef: organization.externalRef!,
    rnc: organization.rnc,
    razonSocial: organization.razonSocial,
    address: organization.address ?? undefined,
    plan: organization.plan,
    environment: organization.ambiente,
    certification: certificationStatusOf(organization.ambiente),
    isActive: organization.isActive,
    createdAt: organization.createdAt.toISOString(),
  };
}

export interface PartnersDependencies {
  logger: Logger;
  /** Emails a new admin the link to choose their password. */
  auth: Pick<AuthService, 'sendAccountSetup'>;
  now: () => Date;
}

/**
 * Partner provisioning (BILLINGSOFT_ARCHITECTURE.md §6.4): the Organizations a partner creates for
 * its customers, and keeps track of. Every method runs for the partner — the tenant context of a
 * `/v1/partner` request — and only ever sees the customers that partner provisioned. Changes are
 * audited in the partner's own trail, attributed to the API key.
 */
export function createPartners({ logger, auth, now }: PartnersDependencies) {
  const partnerId = () => currentOrganizationId('Managing customer Organizations');
  const partnerTrial = createPartnerTrial({ logger, now });

  /** A partner on trial has a few customers at most: adding or bringing one back counts. */
  async function assertRoomForCustomer(): Promise<void> {
    const partner = await Organization.findById(partnerId());
    if (partner) await partnerTrial.assertCanAddCustomer(partner);
  }

  /** The partner's customer `id`; 404 for a malformed id exactly as for an unknown one. */
  async function findCustomer(id: string): Promise<OrganizationDocument> {
    const customer = isValidObjectId(id)
      ? await Organization.findOne({ _id: id, partnerId: partnerId() })
      : null;
    if (!customer) throw new AppError(404, 'NOT_FOUND', 'Organization not found.');
    return customer;
  }

  return {
    async list(page: number, externalRef?: string): Promise<PartnerOrganizationListResponse> {
      const filter = { partnerId: partnerId(), ...(externalRef && { externalRef }) };
      const { skip, limit } = pageWindow(page, PARTNER_PAGE_SIZE);
      const [organizations, total] = await Promise.all([
        Organization.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit),
        Organization.countDocuments(filter),
      ]);
      return {
        organizations: organizations.map(toPartnerOrganization),
        page,
        pageSize: PARTNER_PAGE_SIZE,
        total,
      };
    },

    async get(id: string): Promise<PartnerOrganization> {
      return toPartnerOrganization(await findCustomer(id));
    },

    /**
     * Provisions the customer's Organization as the platform console does an operator's, linked to
     * the partner; its first administrator is emailed a link to choose a password, with which they
     * sign in to upload the digital certificate and complete the certification.
     */
    async create(
      { admin, ...customer }: CreatePartnerOrganizationRequest,
      apiClientId: Types.ObjectId,
    ): Promise<CreatePartnerOrganizationResponse> {
      const partner = partnerId();
      await assertRoomForCustomer();
      const actor = apiClientActor(apiClientId);
      let created;
      try {
        created = await runAsPlatform(
          { reason: 'provision a partner’s customer', actor, logger },
          () =>
            mongoose.connection.transaction(async (session) => {
              const provisioned = await provisionOrganization(
                { ...customer, partnerId: partner },
                admin,
                session,
              );
              await runWithTenant(partner, () =>
                recordAudit(
                  {
                    actor,
                    action: 'partner.organization_created',
                    details: {
                      id: String(provisioned.organization._id),
                      externalRef: customer.externalRef,
                      rnc: customer.rnc,
                    },
                  },
                  logger,
                  session,
                ),
              );
              return provisioned;
            }),
        );
      } catch (err) {
        throw duplicateOrganizationError(err) ?? err;
      }
      return {
        organization: toPartnerOrganization(created.organization),
        admin: await inviteAdmin(auth, created.adminUserId, created.organization, now()),
      };
    },

    /** Applies the partner's changes, recording only those that changed, with old and new values. */
    async update(
      id: string,
      changes: UpdatePartnerOrganizationRequest,
      apiClientId: Types.ObjectId,
    ): Promise<PartnerOrganization> {
      const partner = partnerId();
      const customer = await findCustomer(id);
      if (changes.isActive === true && !customer.isActive) await assertRoomForCustomer();
      const diff: Record<string, { from: unknown; to: unknown }> = {};
      for (const field of EDITABLE_FIELDS) {
        const to = changes[field];
        if (to !== undefined && customer[field] !== to) {
          diff[field] = { from: customer[field], to };
          customer.set(field, to);
        }
      }
      if (Object.keys(diff).length > 0) {
        await mongoose.connection.transaction(async (session) => {
          await customer.save({ session });
          await runWithTenant(partner, () =>
            recordAudit(
              {
                actor: apiClientActor(apiClientId),
                action: 'partner.organization_updated',
                details: { id: String(customer._id), ...diff },
              },
              logger,
              session,
            ),
          );
        });
      }
      return toPartnerOrganization(customer);
    },
  };
}

export type Partners = ReturnType<typeof createPartners>;
