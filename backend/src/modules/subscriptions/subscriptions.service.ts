import {
  PARTNER_TRIAL_MAX_DOCUMENTS,
  PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT,
  TERMS_VERSION,
  TRIAL_MAX_DOCUMENTS,
  termsOf,
  upgradeRecommendationOf,
  type Subscription,
} from '@billingsoft/shared';
import mongoose, { type Types } from 'mongoose';
import { userActor } from '../../lib/actor';
import { dominicanDate, dominicanMidnight as dominicanMidnightOf } from '../../lib/dominicanTime';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import { CollectionMandate } from '../collections/collectionMandate.model';
import { EcfDocument } from '../documents/ecfDocument.model';
import { OrganizationMembership } from '../memberships/membership.model';
import { isPartnerPlan } from '../organizations/apiAccess';
import { Organization } from '../organizations/organization.model';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import type { IssuerResolver } from '../billing/issuer';
import { notChargedReason } from '../billing/charges.service';
import { nextChargeDay } from '../billing/cycles';
import { currentPrices } from '../billing/planPrices';
import { quotaWindow } from '../billing/usageMonths';
import { billingOf, isFreePlan, transactionsFilter, trialDocumentsFilter } from './billing';
import { accessOf, cycleAnchorOf, isPrepaid, lastPeriodStart, lockReasonOf } from './entitlement';
import { createPartnerTrial, startCustomerContracts } from './partnerTrial';
import { priceChangeNoticeOf } from './priceChangeNotice';
import { TermsAcceptance, type TERMS_CONTEXTS } from './termsAcceptance.model';

export interface SubscriptionsDependencies {
  logger: Logger;
  now: () => Date;
  /** Tells BillingSoft's own Organization, which no subscription binds; absent: none is known. */
  issuer?: Pick<IssuerResolver, 'organizationId'>;
}

/**
 * The day BillingSoft charges `organization` next: when its paid term ends and renews, if it pays by
 * card and has not cancelled; the day of the month its plan started, if it pays by transfer;
 * nothing when nothing is charged to it (`notChargedReason`).
 */
function nextChargeOn(
  organization: OrganizationDocument,
  prepaid: boolean,
  instant: Date,
  issuerId: string | null,
): string | null {
  if (prepaid) {
    const { term } = organization;
    return term && !term.canceledAt && term.paidThrough > instant
      ? dominicanDate(term.paidThrough)
      : null;
  }
  return notChargedReason(organization, issuerId)
    ? null
    : nextChargeDay(cycleAnchorOf(organization, false), instant);
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The current Organization's subscription and what it has used of it (shared `plans.ts`): its
 * active users, and the e-CF it issued this calendar month — every type, whatever DGII answered,
 * received documents and those issued to DGII's test and certification environments excluded
 * (`transactionsFilter`).
 * What its plan costs is worked out by `billingOf`. Only users are limited: transactions beyond the
 * plan's are issued, and counted as extra, to be charged at the plan's per-transaction price.
 */
export function createSubscriptions({ logger, now, issuer }: SubscriptionsDependencies) {
  const organizationId = () => currentOrganizationId('Reading the subscription');

  const partnerTrial = createPartnerTrial({ logger, now });

  const activeUsers = () =>
    OrganizationMembership.countDocuments({ organizationId: organizationId(), isActive: true });

  async function current(): Promise<Subscription> {
    const instant = now();
    const [organization, users, prices, issuerId] = await Promise.all([
      Organization.findById(organizationId()),
      activeUsers(),
      currentPrices(),
      issuer?.organizationId() ?? null,
    ]);
    if (!organization) throw new Error(`Organization ${String(organizationId())} not found`);

    const prepaid = isPrepaid(organization, issuerId);
    // A partner's customer is charged with its partner, monthly like it, and locked with it.
    const partner = organization.partnerId
      ? await Organization.findById(organization.partnerId).select('lock')
      : null;
    // Its transactions are those of this calendar month, or since its plan, or its first payment,
    // started if that was this month.
    const period = quotaWindow(cycleAnchorOf(organization, prepaid), instant);
    const billingInterval = partner ? 'monthly' : organization.billingInterval;

    const { plan, term } = organization;
    // A partner and its customers share the partner's trial, and its limits and lock.
    const trial = prepaid ? null : await partnerTrial.of(organization);
    const trialEndsAt = trial?.endsAt ?? organization.trialEndsAt;
    const locked = lockReasonOf(organization, partner);
    const access = locked
      ? { status: 'locked' as const, lockedReason: locked }
      : prepaid
        ? accessOf(organization, instant, isFreePlan(organization, prices))
        : trial
          ? trial.ended
            ? { status: 'locked' as const, lockedReason: 'trial_ended' as const }
            : { status: 'trial' as const }
          : {
              status:
                trialEndsAt && trialEndsAt > instant ? ('trial' as const) : ('active' as const),
            };
    // On the trial it is the trial's own documents (marked when issued) that are counted; after it,
    // the transactions of the plan in this period.
    const issued = await EcfDocument.countDocuments(
      access.status === 'trial' ? trialDocumentsFilter() : transactionsFilter(period),
    );
    const billing = billingOf({ ...organization.toObject(), billingInterval }, issued, prices);
    const trialUsage =
      trial?.role === 'partner' && !trial.ended ? await partnerTrial.usage(trial.partner) : null;
    return {
      plan,
      billingInterval,
      status: access.status,
      prepaid,
      ...('lockedReason' in access && access.lockedReason && { lockedReason: access.lockedReason }),
      ...('graceEndsAt' in access &&
        access.graceEndsAt && { graceEndsAt: access.graceEndsAt.toISOString() }),
      ...(access.status === 'grace' &&
        term &&
        (await CollectionMandate.exists({
          organizationId: organization._id,
          status: 'active',
        })) && { renewing: true }),
      term:
        prepaid && term
          ? {
              start: dominicanMidnightOf(lastPeriodStart(term)).toISOString(),
              end: term.paidThrough.toISOString(),
              periodMonths: term.periodMonths,
              ...(term.canceledAt && { canceledAt: term.canceledAt.toISOString() }),
            }
          : null,
      ...(organization.cancellationRequest && {
        cancellationRequestedAt: organization.cancellationRequest.requestedAt.toISOString(),
      }),
      ...(organization.customPlanRequest && {
        customPlanRequest: {
          transactions: organization.customPlanRequest.transactions,
          requestedAt: organization.customPlanRequest.requestedAt.toISOString(),
        },
      }),
      trialEndsAt: trialEndsAt?.toISOString(),
      ...(trial && {
        partnerTrial: {
          role: trial.role,
          ...(trialUsage && { tenants: trialUsage.customers, documents: trialUsage.documents }),
        },
      }),
      termsAccepted: !prepaid || organization.acceptedTerms?.version === TERMS_VERSION,
      priceChange: prepaid ? await priceChangeNoticeOf(organization, instant) : null,
      billedBy: organization.partnerId ? 'partner' : 'billingsoft',
      discount: billing.discount,
      charge: billing.charge,
      // What the plan costs the Organization is what the app compares: nothing for the partner
      // itself or an Organization with no plan to compare (quoted), which have none.
      recommendation:
        billing.allowance && !isPartnerPlan(plan)
          ? upgradeRecommendationOf({
              allowance: billing.allowance,
              used: issued,
              prices,
              discount: billing.discount,
            })
          : null,
      period: { start: period.start.toISOString(), end: period.end.toISOString() },
      nextChargeOn: nextChargeOn(organization, prepaid, instant, issuerId),
      users: { used: users, limit: billing.terms?.users ?? null },
      transactions: {
        used: issued,
        // On the trial only a few documents may be issued to production, whatever the plan says.
        included:
          prepaid && access.status === 'trial' && billing.terms
            ? Math.min(billing.terms.transactions, TRIAL_MAX_DOCUMENTS)
            : trial && access.status === 'trial' && billing.terms
              ? Math.min(
                  billing.terms.transactions,
                  trial.role === 'tenant'
                    ? PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT
                    : PARTNER_TRIAL_MAX_DOCUMENTS,
                )
              : (billing.terms?.transactions ?? null),
        // A prepaid Organization never issues past what it paid for: its extras are bought first.
        extra: prepaid ? 0 : billing.extra,
        overageUnitPrice: billing.overageUnitPrice,
        overageAmount: prepaid ? 0 : billing.overageAmount,
        packs: organization.packBalance,
      },
    };
  }

  return {
    current,

    /**
     * The Organization accepts the version of the terms and conditions in force: kept as evidence
     * (who, when, from where) and on the Organization, so it is not asked again until they change.
     */
    async acceptTerms(
      actorId: Types.ObjectId,
      context: (typeof TERMS_CONTEXTS)[number],
      origin: { ip?: string; userAgent?: string } = {},
    ): Promise<void> {
      const id = organizationId();
      const acceptedAt = now();
      await TermsAcceptance.create({
        organizationId: id,
        userId: actorId,
        version: TERMS_VERSION,
        context,
        acceptedAt,
        ...(origin.ip && { ip: origin.ip.slice(0, 64) }),
        ...(origin.userAgent && { userAgent: origin.userAgent.slice(0, 300) }),
      });
      await Organization.updateOne(
        { _id: id },
        { $set: { acceptedTerms: { version: TERMS_VERSION, acceptedAt, acceptedBy: actorId } } },
      );
    },

    /**
     * A partner ends its trial by starting to pay, whenever it wants: the limits and the lock of
     * the trial are gone at once for it and its customers, and its plan (and its customers') begin
     * to be charged to it from now, in the monthly charge. Only a partner is on a trial it ends
     * this way; the others subscribe by card.
     */
    async startPaying(actorId: Types.ObjectId): Promise<Subscription> {
      const organization = await Organization.findById(organizationId());
      if (!organization) throw new Error(`Organization ${String(organizationId())} not found`);
      if (organization.partnerId || !isPartnerPlan(organization.plan)) {
        throw new AppError(403, 'FORBIDDEN', 'Solo un socio termina su prueba de este modo.');
      }
      if (!organization.trialEndsAt) {
        throw new AppError(409, 'CONFLICT', 'Su organización ya está pagando su plan.');
      }
      const endedAt = now();
      const from = organization.trialEndsAt;
      await mongoose.connection.transaction(async (session) => {
        organization.set('trialEndsAt', undefined);
        await organization.save({ session });
        await startCustomerContracts(organization._id, endedAt, session);
        await recordAudit(
          {
            actor: userActor(actorId),
            action: 'subscription.trial_ended',
            details: { trialEndsAt: { from, to: null } },
          },
          logger,
          session,
        );
      });
      return current();
    },

    /** Refuses a new (or reactivated) user when the plan's users are all taken. */
    async assertUserSeatAvailable(): Promise<void> {
      const organization = await Organization.findById(organizationId()).select('plan');
      const limit = organization ? termsOf(organization.plan)?.users : undefined;
      if (limit !== undefined && (await activeUsers()) >= limit) {
        throw new AppError(
          409,
          'CONFLICT',
          `Su plan incluye ${plural(limit, 'usuario', 'usuarios')}, y ya los está usando. Desactive a alguien o cambie de plan.`,
        );
      }
    },
  };
}

export type Subscriptions = ReturnType<typeof createSubscriptions>;
