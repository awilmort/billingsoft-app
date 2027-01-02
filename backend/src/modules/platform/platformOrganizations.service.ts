import { ownerEmails } from '../billing/recipient';
import {
  customMonthlyPriceOf,
  planChargeOf,
  pricedPlanOf,
  type CertificationState,
  type CreateOrganizationResponse,
  type PartnerStatement,
  type PlanDiscount,
  type PlatformOrganization,
  type Subscription,
  type UpdateOrganizationRequest,
  type createOrganizationRequestSchema,
} from '@billingsoft/shared';
import mongoose, { Types, type ClientSession } from 'mongoose';
import type { z } from 'zod';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import type { AuthService } from '../auth/auth.service';
import type { Certification } from '../certification/certification.service';
import { CollectionMandate } from '../collections/collectionMandate.model';
import { Organization } from '../organizations/organization.model';
import { toAccountLock } from '../billing/locks';
import { currentPrice, currentPrices } from '../billing/planPrices';
import { isPartnerPlan } from '../organizations/apiAccess';
import { startCustomContract } from '../organizations/customContract';
import { changeRnc } from '../organizations/rncChange';
import { planDiscountOf } from '../organizations/planDiscount';
import {
  duplicateOrganizationError,
  inviteAdmin,
  provisionOrganization,
} from '../organizations/provisioning';
import type { PartnerStatementService } from '../partners/statement.service';
import { isFreePlan } from '../subscriptions/billing';
import { graceEnd, isPrepaid } from '../subscriptions/entitlement';
import { startCustomerContracts } from '../subscriptions/partnerTrial';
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
] as const;

const notFound = () => new AppError(404, 'NOT_FOUND', 'Recurso no encontrado.');

const sameDiscount = (a: PlanDiscount | null, b: PlanDiscount | null): boolean =>
  a?.kind === b?.kind && a?.value === b?.value;

/**
 * Refuses the Organization a discount unless it has a price to take it off: BillingSoft sets none
 * for a custom plan (it is negotiated), and a partner's customer is already charged to the partner
 * below retail (`PARTNER_CUSTOMER_DISCOUNT`), which no other discount stacks on. Checked whenever
 * the discount, the plan or the interval changes, so a plan change cannot leave a discount that
 * applies to nothing.
 */
function assertDiscountApplies(organization: OrganizationDocument): void {
  if (!organization.discount) return;
  const message = organization.partnerId
    ? 'Este cliente de un socio ya tiene el precio de mayorista: no admite otro descuento.'
    : organization.plan === 'custom'
      ? 'Un plan personalizado no tiene precio publicado que descontar. Quite el descuento o elija otro plan.'
      : undefined;
  if (message) throw new AppError(409, 'CONFLICT', message, { discount: message });
}

/**
 * Refuses a partner's customer for testing (`sandbox`) the test environment's end and a taxpayer:
 * it is only ever in DGII's test environment, with the placeholder RNC BillingSoft gave it. Its
 * partner makes it a real customer (`PATCH` with `sandbox: false` and its RNC).
 */
function assertStaysForTesting(
  organization: OrganizationDocument,
  changes: Pick<UpdateOrganizationRequest, 'ambiente' | 'rnc'>,
): void {
  if (!organization.sandbox) return;
  if (changes.rnc !== undefined || (changes.ambiente && changes.ambiente !== 'testecf')) {
    const message =
      'Un cliente de prueba no cambia de RNC ni sale del ambiente de pruebas: su socio lo convierte en real.';
    throw new AppError(409, 'CONFLICT', message, { rnc: message });
  }
}

/** Refuses the partner plan to an Organization a partner provisioned: it cannot be a partner. */
function assertCanHavePlan(organization: OrganizationDocument): void {
  if (organization.partnerId && isPartnerPlan(organization.plan)) {
    const message = 'Un cliente de un socio no puede tener el plan de socio.';
    throw new AppError(409, 'CONFLICT', message, { plan: message });
  }
}

/** Refuses a partner a year-at-a-time plan: a partner is charged monthly, whatever its plan. */
function assertPartnerIsMonthly(organization: OrganizationDocument): void {
  if (isPartnerPlan(organization.plan) && organization.billingInterval !== 'monthly') {
    const message = 'Un socio solo puede pagar mensualmente.';
    throw new AppError(409, 'CONFLICT', message, { billingInterval: message });
  }
}

/**
 * Refuses an amount in pesos that is more than one charge of the Organization's plan: at the price
 * it contracted, or the list's for a plan it changes to.
 */
async function assertDiscountWithinPrice(
  discount: PlanDiscount,
  organization: OrganizationDocument,
): Promise<void> {
  const plan = pricedPlanOf(organization.plan);
  if (discount.kind !== 'amount' || !plan) return;
  const contracted = organization.isModified('plan')
    ? undefined
    : organization.contract?.monthlyPrice;
  const monthlyPrice = contracted ?? (await currentPrice(plan));
  const { price } = planChargeOf(plan, organization.billingInterval, undefined, monthlyPrice);
  if (discount.value > price) {
    const message = `El monto no puede pasar del precio del plan (${price}).`;
    throw new AppError(400, 'VALIDATION_ERROR', message, { discount: message });
  }
}

export function toPlatformOrganization(
  organization: OrganizationDocument,
  ownerEmail?: string,
): PlatformOrganization {
  const contactEmail = organization.billing?.email || organization.email || ownerEmail;
  return {
    ...(ownerEmail && { ownerEmail }),
    ...(contactEmail && { contactEmail }),
    id: String(organization._id),
    razonSocial: organization.razonSocial,
    rnc: organization.rnc,
    plan: organization.plan,
    billingInterval: organization.billingInterval,
    trialEndsAt: organization.trialEndsAt?.toISOString(),
    discount: planDiscountOf(organization),
    ...(organization.contract?.transactions && {
      contract: {
        transactions: organization.contract.transactions,
        monthlyPrice: organization.contract.monthlyPrice,
        startedAt: organization.contract.startedAt.toISOString(),
      },
    }),
    ...toAccountLock(organization),
    ...(organization.customPlanRequest && {
      customPlanRequest: {
        transactions: organization.customPlanRequest.transactions,
        requestedAt: organization.customPlanRequest.requestedAt.toISOString(),
      },
    }),
    address: organization.address ?? undefined,
    ambiente: organization.ambiente,
    onboardingStatus: organization.onboardingStatus,
    isActive: organization.isActive,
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
  /** Reads where an Organization's DGII certification stands, for the operator who follows it. */
  certification: Pick<Certification, 'state'>;
  /** Works out what a partner owes, for the operator who bills it. */
  statements: Pick<PartnerStatementService, 'current'>;
  /**
   * Ends the card subscription of an Organization put on a custom plan, which is paid by transfer:
   * a card still charging it every month would charge it twice. Absent: there is no card billing.
   */
  endCardSubscription?: (organizationId: Types.ObjectId, by: string) => Promise<void>;
  /** Refuses while the card is being charged for its renewal, when it cannot be ended. */
  requireNotCharging?: (organizationId: Types.ObjectId) => Promise<void>;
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
  certification,
  statements,
  endCardSubscription,
  requireNotCharging,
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

  /** One Organization as the console shows it, with the email of its owner. */
  async function withOwner(organization: OrganizationDocument): Promise<PlatformOrganization> {
    const owners = await ownerEmails([organization._id]);
    return toPlatformOrganization(organization, owners.get(String(organization._id)));
  }

  return {
    async list(): Promise<PlatformOrganization[]> {
      const organizations = await Organization.find().sort({ createdAt: -1, _id: -1 });
      const owners = await ownerEmails(organizations.map((organization) => organization._id));
      return organizations.map((organization) =>
        toPlatformOrganization(organization, owners.get(String(organization._id))),
      );
    },

    async get(id: string): Promise<PlatformOrganization> {
      return withOwner(await findOrganization(id));
    },

    /** The Organization's plan and what it has used of it this month. */
    async subscription(id: string): Promise<Subscription> {
      const organization = await findOrganization(id);
      return runWithTenant(organization._id, () => subscriptions.current());
    },

    /**
     * Where the Organization's DGII certification stands, exactly as the Organization's own wizard
     * reads it, whichever way it completes the process.
     */
    async certification(id: string): Promise<CertificationState> {
      const organization = await findOrganization(id);
      return runWithTenant(organization._id, () => certification.state());
    },

    /**
     * What the partner `id` owes BillingSoft this month: its platform fee and its customers' plans.
     * 409 for an Organization that is not a partner.
     */
    async partnerStatement(id: string, operatorId: Types.ObjectId): Promise<PartnerStatement> {
      const organization = await findOrganization(id);
      if (!isPartnerPlan(organization.plan)) {
        throw new AppError(409, 'CONFLICT', 'Esta organización no es un socio.');
      }
      return runWithTenant(organization._id, () =>
        statements.current(`platform:${String(operatorId)}`),
      );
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
        organization: await withOwner(created.organization),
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
      now: Date,
    ): Promise<PlatformOrganization> {
      let updated;
      try {
        updated = await asOperator(operatorId, 'update an Organization', async (session) => {
          const current = await findOrganization(id, session);
          const diff: Record<string, { from: unknown; to: unknown }> = {};
          // Whether BillingSoft asks it for nothing, before and after: that decides its card
          // subscription and the days it is given to pay.
          const prices = await currentPrices();
          const isFree = () => isPrepaid(current) && isFreePlan(current, prices);
          const wasFree = isFree();
          assertStaysForTesting(current, changes);
          if (changes.rnc !== undefined && current.rnc !== changes.rnc) {
            const { rnc: from, ambiente } = current;
            const reset = await changeRnc(current, changes.rnc, now, session);
            diff.rnc = { from, to: changes.rnc };
            if (ambiente !== current.ambiente) {
              diff.ambiente = { from: ambiente, to: current.ambiente };
            }
            if (reset.certificate || reset.certification || reset.testSetDocuments > 0) {
              diff.reset = { from: reset, to: null };
            }
          }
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
          if (changes.discount !== undefined) {
            // `null` takes the discount away.
            const from = planDiscountOf(current) ?? null;
            if (!sameDiscount(from, changes.discount)) {
              diff.discount = { from, to: changes.discount };
              current.set('discount', changes.discount ?? undefined);
            }
          }
          if (changes.customContract) {
            if (isPartnerPlan(current.plan)) {
              const message = 'Un socio no puede tener un plan personalizado.';
              throw new AppError(409, 'CONFLICT', message, { customContract: message });
            }
            const { transactions } = changes.customContract;
            const monthlyPrice =
              changes.customContract.monthlyPrice ??
              customMonthlyPriceOf(transactions, await currentPrices());
            const was = current.contract?.transactions
              ? {
                  transactions: current.contract.transactions,
                  monthlyPrice: current.contract.monthlyPrice,
                }
              : null;
            const wasPlan = current.plan;
            if (startCustomContract(current, { transactions, monthlyPrice }, now)) {
              if (wasPlan !== 'custom') diff.plan = { from: wasPlan, to: 'custom' };
              diff.customContract = { from: was, to: { transactions, monthlyPrice } };
            }
          }
          if (changes.customPlanRequest === null && current.customPlanRequest) {
            diff.customPlanRequest = {
              from: { transactions: current.customPlanRequest.transactions },
              to: null,
            };
            current.set('customPlanRequest', undefined);
          }
          if (diff.plan) assertCanHavePlan(current);
          if (diff.plan || diff.billingInterval) assertPartnerIsMonthly(current);
          if (diff.discount || diff.plan || diff.billingInterval) assertDiscountApplies(current);
          if (diff.discount && changes.discount) {
            await assertDiscountWithinPrice(changes.discount, current);
          }
          if (Object.keys(diff).length === 0) {
            return { organization: current, certified: false, becameFree: false };
          }
          const becameFree = !wasFree && isFree();
          if (changes.customContract || becameFree) await requireNotCharging?.(current._id);
          if (wasFree && !isFree()) {
            // It owes something now: it is given a few days to pay before it is locked.
            const until = graceEnd(now);
            diff.paymentGraceUntil = { from: current.paymentGraceUntil ?? null, to: until };
            current.set('paymentGraceUntil', until);
          }

          await current.save({ session });
          if (diff.trialEndsAt && !current.trialEndsAt && isPartnerPlan(current.plan)) {
            await startCustomerContracts(current._id, now, session);
          }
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
          return { organization: current, certified: diff.ambiente?.to === 'ecf', becameFree };
        });
      } catch (err) {
        // The new RNC is another Organization's.
        throw duplicateOrganizationError(err) ?? err;
      }
      const { organization, certified, becameFree } = updated;
      // A plan on a custom contract is paid by transfer, and one that costs nothing is not paid:
      // a card still charging either would charge it for what it does not owe.
      if (
        (changes.customContract || becameFree) &&
        endCardSubscription &&
        (await CollectionMandate.exists({
          organizationId: organization._id,
          status: { $in: ['pending', 'active', 'past_due'] },
        }))
      ) {
        await endCardSubscription(organization._id, `platform:${String(operatorId)}`);
      }
      if (certified) {
        // DGII certified it: its webhook is told.
        await runWithTenant(organization._id, () =>
          events?.emit('organization.certified', { environment: 'ecf' }),
        );
      }
      return withOwner(organization);
    },
  };
}

export type PlatformOrganizationsService = ReturnType<typeof createPlatformOrganizationsService>;
