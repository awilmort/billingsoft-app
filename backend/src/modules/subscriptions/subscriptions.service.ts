import {
  TERMS_VERSION,
  TRIAL_MAX_DOCUMENTS,
  termsOf,
  type ChangeSubscriptionRequest,
  type Subscription,
} from '@billingsoft/shared';
import mongoose, { type Types } from 'mongoose';
import { userActor } from '../../lib/actor';
import {
  addMonths,
  dominicanDate,
  dominicanMidnight as dominicanMidnightOf,
  dominicanMonth,
} from '../../lib/dominicanTime';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import { EcfDocument } from '../documents/ecfDocument.model';
import { OrganizationMembership } from '../memberships/membership.model';
import { isPartnerPlan } from '../organizations/apiAccess';
import { Organization } from '../organizations/organization.model';
import type { IssuerResolver } from '../billing/issuer';
import { currentPrices } from '../billing/planPrices';
import { billingOf, transactionsFilter } from './billing';
import { accessOf, isPrepaid, quotaWindow } from './entitlement';
import { priceChangeNoticeOf } from './priceChangeNotice';
import { TermsAcceptance, type TERMS_CONTEXTS } from './termsAcceptance.model';

export interface SubscriptionsDependencies {
  logger: Logger;
  now: () => Date;
  /** Tells BillingSoft's own Organization, which no subscription binds; absent: none is known. */
  issuer?: Pick<IssuerResolver, 'organizationId'>;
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
    const period = prepaid
      ? quotaWindow(organization.term?.anchorAt ?? organization.createdAt, instant)
      : dominicanMonth(instant);
    const issued = await EcfDocument.countDocuments(transactionsFilter(period));

    const { plan, trialEndsAt, term } = organization;
    const billing = billingOf(organization, issued, prices);
    const access = prepaid
      ? accessOf(organization, instant)
      : { status: trialEndsAt && trialEndsAt > instant ? ('trial' as const) : ('active' as const) };
    return {
      plan,
      billingInterval: organization.billingInterval,
      status: access.status,
      prepaid,
      ...('lockedReason' in access && access.lockedReason && { lockedReason: access.lockedReason }),
      ...('graceEndsAt' in access &&
        access.graceEndsAt && { graceEndsAt: access.graceEndsAt.toISOString() }),
      term:
        prepaid && term
          ? {
              start: dominicanMidnightOf(
                addMonths(dominicanDate(term.anchorAt), term.periodMonths * (term.periods - 1)),
              ).toISOString(),
              end: term.paidThrough.toISOString(),
              periodMonths: term.periodMonths,
            }
          : null,
      trialEndsAt: trialEndsAt?.toISOString(),
      termsAccepted: !prepaid || organization.acceptedTerms?.version === TERMS_VERSION,
      priceChange: prepaid ? await priceChangeNoticeOf(organization, instant) : null,
      billedBy: organization.partnerId ? 'partner' : 'billingsoft',
      discount: billing.discount,
      charge: billing.charge,
      period: { start: period.start.toISOString(), end: period.end.toISOString() },
      users: { used: users, limit: billing.terms?.users ?? null },
      transactions: {
        used: issued,
        // On the trial only a few documents may be issued to production, whatever the plan says.
        included:
          prepaid && access.status === 'trial' && billing.terms
            ? Math.min(billing.terms.transactions, TRIAL_MAX_DOCUMENTS)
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

    /**
     * The Organization changes its own plan and/or billing interval, effective at once, recording
     * what changed. Refused for an Organization whose plan its partner manages or that is on a
     * custom or partner plan (changed through the partner or BillingSoft), and for a plan with fewer users
     * than the Organization has active: those are deactivated first, never removed on its behalf.
     */
    async change(
      changes: ChangeSubscriptionRequest,
      actorId: Types.ObjectId,
    ): Promise<Subscription> {
      const organization = await Organization.findById(organizationId());
      if (!organization) throw new Error(`Organization ${String(organizationId())} not found`);
      if (organization.partnerId) {
        throw new AppError(403, 'FORBIDDEN', 'Su plan lo gestiona su proveedor.');
      }
      if (organization.plan === 'custom') {
        throw new AppError(
          403,
          'FORBIDDEN',
          'Su plan es personalizado: escríbanos para cambiarlo.',
        );
      }
      if (isPartnerPlan(organization.plan)) {
        throw new AppError(403, 'FORBIDDEN', 'Su plan es de socio: escríbanos para cambiarlo.');
      }

      // Once an Organization has paid, a change of plan is a new subscription, charged in full from
      // today; it is made by subscribing to the plan (card collection), not by editing the plan.
      if (organization.term && isPrepaid(organization, await issuer?.organizationId())) {
        throw new AppError(
          409,
          'CONFLICT',
          'Para cambiar de plan, suscríbase al plan que quiere: se cobra completo desde hoy y su ciclo de pago empieza ese día.',
        );
      }

      const newTerms = changes.plan ? termsOf(changes.plan) : undefined;
      const used = await activeUsers();
      if (newTerms && used > newTerms.users) {
        const message = `Tiene ${plural(used, 'usuario activo', 'usuarios activos')} y ese plan incluye ${newTerms.users}. Desactive usuarios antes de cambiar.`;
        throw new AppError(409, 'CONFLICT', message, { plan: message });
      }

      const diff: Record<string, { from: unknown; to: unknown }> = {};
      for (const field of ['plan', 'billingInterval'] as const) {
        const to = changes[field];
        if (to !== undefined && organization[field] !== to) {
          diff[field] = { from: organization[field], to };
          organization.set(field, to);
        }
      }
      if (Object.keys(diff).length > 0) {
        await mongoose.connection.transaction(async (session) => {
          await organization.save({ session });
          await recordAudit(
            { actor: userActor(actorId), action: 'subscription.changed', details: diff },
            logger,
            session,
          );
        });
      }
      return current();
    },
  };
}

export type Subscriptions = ReturnType<typeof createSubscriptions>;
