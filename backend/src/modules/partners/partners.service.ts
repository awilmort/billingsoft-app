import {
  certificationStatusOf,
  customMonthlyPriceOf,
  type CreatePartnerOrganizationRequest,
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
import type { PartnerCustomers } from '../billing/partnerCustomers';
import { currentPrices } from '../billing/planPrices';
import { startCustomContract } from '../organizations/customContract';
import { Organization } from '../organizations/organization.model';
import { createPartnerTrial } from '../subscriptions/partnerTrial';
import { duplicateOrganizationError, createOrganization } from '../organizations/provisioning';
import type {
  CertificationFacts,
  CertificationFactsReader,
} from '../certification/certificationFacts';

export const PARTNER_PAGE_SIZE = 25;

/** The fields a partner may change of a customer, in the order an audit record lists them. */
const EDITABLE_FIELDS = ['razonSocial', 'address', 'plan', 'isActive'] as const;

export function toPartnerOrganization(
  organization: OrganizationDocument,
  { certificate, process }: CertificationFacts,
): PartnerOrganization {
  return {
    id: String(organization._id),
    externalRef: organization.externalRef!,
    rnc: organization.rnc,
    razonSocial: organization.razonSocial,
    address: organization.address ?? undefined,
    plan: organization.plan,
    ...(organization.contract?.transactions && {
      customTransactions: organization.contract.transactions,
    }),
    environment: organization.ambiente,
    certification: certificationStatusOf(organization.ambiente),
    certificate,
    process,
    isActive: organization.isActive,
    createdAt: organization.createdAt.toISOString(),
  };
}

export interface PartnersDependencies {
  logger: Logger;
  /** Charges the partner for a customer it adds, and tells it. */
  billing: Pick<PartnerCustomers, 'added'>;
  /** Where its customers' certificates and certifications stand. */
  facts: Pick<CertificationFactsReader, 'ofOrganizations'>;
  now: () => Date;
}

/**
 * Partner provisioning (BILLINGSOFT_ARCHITECTURE.md §6.4): the Organizations a partner creates for
 * its customers, and keeps track of. Every method runs for the partner — the tenant context of a
 * `/v1/partner` request — and only ever sees the customers that partner provisioned. Changes are
 * audited in the partner's own trail, attributed to the API key.
 */
export function createPartners({ logger, billing, facts, now }: PartnersDependencies) {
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

  /** The customers as the partner sees them, with where their certificates and certifications stand. */
  async function present(
    customers: OrganizationDocument[],
    apiClientId: Types.ObjectId,
  ): Promise<PartnerOrganization[]> {
    const standing = await facts.ofOrganizations(customers, apiClientActor(apiClientId));
    return customers.map((customer) =>
      toPartnerOrganization(customer, standing.get(String(customer._id))!),
    );
  }

  return {
    async list(
      page: number,
      apiClientId: Types.ObjectId,
      externalRef?: string,
    ): Promise<PartnerOrganizationListResponse> {
      const filter = { partnerId: partnerId(), ...(externalRef && { externalRef }) };
      const { skip, limit } = pageWindow(page, PARTNER_PAGE_SIZE);
      const [organizations, total] = await Promise.all([
        Organization.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit),
        Organization.countDocuments(filter),
      ]);
      return {
        organizations: await present(organizations, apiClientId),
        page,
        pageSize: PARTNER_PAGE_SIZE,
        total,
      };
    },

    async get(id: string, apiClientId: Types.ObjectId): Promise<PartnerOrganization> {
      return (await present([await findCustomer(id)], apiClientId))[0]!;
    },

    /**
     * Provisions the customer's Organization as the platform console does an operator's, linked to
     * the partner. It has no users: the customer never signs in to BillingSoft, the partner acts
     * for it and shows it the certificate upload and the certification.
     */
    async create(
      { customTransactions, ...customer }: CreatePartnerOrganizationRequest,
      apiClientId: Types.ObjectId,
    ): Promise<PartnerOrganization> {
      const partner = partnerId();
      await assertRoomForCustomer();
      const actor = apiClientActor(apiClientId);
      // A custom plan is created under a contract at BillingSoft's price for its size.
      const contract = customTransactions && {
        transactions: customTransactions,
        monthlyPrice: customMonthlyPriceOf(customTransactions, await currentPrices()),
        startedAt: now(),
      };
      let created;
      try {
        created = await runAsPlatform(
          { reason: 'provision a partner’s customer', actor, logger },
          () =>
            mongoose.connection.transaction(async (session) => {
              const provisioned = await createOrganization(
                { ...customer, partnerId: partner, ...(contract && { contract }) },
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
                      plan: customer.plan,
                      ...(customTransactions && { customTransactions }),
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
      await billing.added(created.organization._id, actor);
      return (await present([created.organization], apiClientId))[0]!;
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
      // A custom plan is not set but contracted: for the size it is sent with, at BillingSoft's price.
      const choosesCustom = changes.plan === 'custom';
      for (const field of EDITABLE_FIELDS) {
        if (field === 'plan' && choosesCustom) continue;
        const to = changes[field];
        if (to !== undefined && customer[field] !== to) {
          diff[field] = { from: customer[field], to };
          customer.set(field, to);
        }
      }
      if (choosesCustom) {
        const transactions = changes.customTransactions!;
        const wasPlan = customer.plan;
        const wasTransactions = customer.contract?.transactions ?? null;
        const monthlyPrice = customMonthlyPriceOf(transactions, await currentPrices());
        if (startCustomContract(customer, { transactions, monthlyPrice }, now())) {
          if (wasPlan !== 'custom') diff.plan = { from: wasPlan, to: 'custom' };
          diff.customTransactions = { from: wasTransactions, to: transactions };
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
      return (await present([customer], apiClientId))[0]!;
    },
  };
}

export type Partners = ReturnType<typeof createPartners>;
