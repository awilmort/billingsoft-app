import { termsOf, type ChangeSubscriptionRequest, type Subscription } from '@billingsoft/shared';
import mongoose, { type Types } from 'mongoose';
import { userActor } from '../../lib/actor';
import { dominicanMonth } from '../../lib/dominicanTime';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import { EcfDocument } from '../documents/ecfDocument.model';
import { OrganizationMembership } from '../memberships/membership.model';
import { isPartnerPlan } from '../organizations/apiAccess';
import { Organization } from '../organizations/organization.model';
import { currentPrices } from '../billing/planPrices';
import { billingOf, transactionsFilter } from './billing';

export interface SubscriptionsDependencies {
  logger: Logger;
  now: () => Date;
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
export function createSubscriptions({ logger, now }: SubscriptionsDependencies) {
  const organizationId = () => currentOrganizationId('Reading the subscription');

  const activeUsers = () =>
    OrganizationMembership.countDocuments({ organizationId: organizationId(), isActive: true });

  async function current(): Promise<Subscription> {
    const instant = now();
    const period = dominicanMonth(instant);
    const [organization, users, issued, prices] = await Promise.all([
      Organization.findById(organizationId()),
      activeUsers(),
      EcfDocument.countDocuments(transactionsFilter(period)),
      currentPrices(),
    ]);
    if (!organization) throw new Error(`Organization ${String(organizationId())} not found`);

    const { plan, trialEndsAt } = organization;
    const { discount, terms, extra, charge, overageUnitPrice, overageAmount } = billingOf(
      organization,
      issued,
      prices,
    );
    return {
      plan,
      billingInterval: organization.billingInterval,
      status: !trialEndsAt ? 'active' : trialEndsAt > instant ? 'trial' : 'trial_expired',
      trialEndsAt: trialEndsAt?.toISOString(),
      billedBy: organization.partnerId ? 'partner' : 'billingsoft',
      discount,
      charge,
      period: { start: period.start.toISOString(), end: period.end.toISOString() },
      users: { used: users, limit: terms?.users ?? null },
      transactions: {
        used: issued,
        included: terms?.transactions ?? null,
        extra,
        overageUnitPrice,
        overageAmount,
      },
    };
  }

  return {
    current,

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
