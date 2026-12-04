import {
  CHARGE_STATUSES,
  type BillingOrganization,
  type BillingOverview,
  type BillingRequest,
  type Charge,
  type ChargeStatus,
  type Payment,
} from '@billingsoft/shared';
import { Types } from 'mongoose';
import { dominicanDate, dominicanPeriod, periodBounds } from '../../lib/dominicanTime';
import { pageWindow } from '../../lib/pagination';
import type { Logger } from '../../lib/logger';
import { containsPattern } from '../../lib/search';
import { runAsPlatform } from '../../tenancy/tenantContext';
import { EcfDocument } from '../documents/ecfDocument.model';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { Organization } from '../organizations/organization.model';
import { planDiscountOf } from '../organizations/planDiscount';
import { BillingCharge, type BillingChargeAttributes } from './billingCharge.model';
import { BillingPayment, type BillingPaymentAttributes } from './billingPayment.model';
import { toAccountLock } from './locks';
import { TransferRequest } from './transferRequest.model';
import { isFreePlan } from '../subscriptions/billing';
import { accessOf, isPrepaid } from '../subscriptions/entitlement';
import { currentPrices } from './planPrices';
import { ownerEmails } from './recipient';
import { DgiiSubmission } from '../transmission/dgiiSubmission.model';
import { notChargedReason, type ChargeDocument } from './charges.service';
import type { IssuerResolver } from './issuer';

export const BILLING_PAGE_SIZE = 25;

/** Charges with something still owed. */
const OWING: ChargeStatus[] = ['open', 'partial'];

type Doc<T> = T & { _id: Types.ObjectId; createdAt: Date };

export interface BillingReadsDependencies {
  issuer: IssuerResolver;
  logger: Logger;
  now: () => Date;
}

export interface ChargeFilters {
  status?: ChargeStatus;
  overdue?: boolean;
  period?: string;
  organizationId?: string;
}

/**
 * What the Billing section reads: charges, payments and Organizations in the shapes the console
 * lists them, and the overview's counts. Every list is a page of `BILLING_PAGE_SIZE`, newest first.
 */
export function createBillingReads({ issuer, logger, now }: BillingReadsDependencies) {
  const today = () => dominicanDate(now());

  /** The e-CF documents of BillingSoft's own Organization, by id: status is theirs to say. */
  async function documentStatuses(ids: Types.ObjectId[]) {
    if (ids.length === 0) return new Map<string, string>();
    const documents = await runAsPlatform(
      {
        reason: 'read the status of the e-CF issued for payments',
        actor: 'system:billing',
        logger,
      },
      () => EcfDocument.find({ _id: { $in: ids } }, { status: 1 }).lean(),
    );
    return new Map(documents.map((document) => [String(document._id), document.status]));
  }

  /**
   * What DGII said about documents it rejected or never confirmed, by document id: the reason an
   * operator has to act on, which is otherwise only in the submission's record.
   */
  async function dgiiReasons(ids: Types.ObjectId[]) {
    const reasons = new Map<string, { code?: string; message: string }[]>();
    if (ids.length === 0) return reasons;
    const submissions = await runAsPlatform(
      {
        reason: 'read DGII’s answer to the e-CF issued for payments',
        actor: 'system:billing',
        logger,
      },
      () =>
        DgiiSubmission.find({ documentId: { $in: ids } }, { documentId: 1, messages: 1 })
          .sort({ _id: 1 })
          .lean(),
    );
    // The newest submission of each document has the answer that stands.
    for (const submission of submissions) {
      const messages = (submission.messages ?? []).map((m) => ({
        ...(m.code && { code: m.code }),
        message: m.message,
      }));
      reasons.set(String(submission.documentId), messages);
    }
    return reasons;
  }

  async function organizationRefs(ids: Types.ObjectId[]) {
    const organizations = await Organization.find({ _id: { $in: ids } }).select('razonSocial rnc');
    return new Map(organizations.map((organization) => [String(organization._id), organization]));
  }

  /** The transfers Organizations say they made, waiting for an operator to find them in the bank. */
  async function transferRequests(): Promise<BillingRequest[]> {
    const pending = await TransferRequest.find({ status: 'pending' });
    const [organizations, chargeDocuments] = await Promise.all([
      organizationRefs(pending.map((request) => request.organizationId)),
      BillingCharge.find({ _id: { $in: pending.map((request) => request.chargeId) } }).select(
        'number dueDate',
      ),
    ]);
    const chargeOf = new Map(chargeDocuments.map((charge) => [String(charge._id), charge]));
    return pending.flatMap((request) => {
      const organization = organizations.get(String(request.organizationId));
      const charge = chargeOf.get(String(request.chargeId));
      return organization && charge
        ? [
            {
              kind: 'transfer' as const,
              organization: {
                id: String(organization._id),
                razonSocial: organization.razonSocial,
                rnc: organization.rnc,
              },
              requestedAt: request.createdAt.toISOString(),
              transfer: {
                id: String(request._id),
                amount: request.amount,
                charge: { id: String(charge._id), number: charge.number, dueDate: charge.dueDate },
              },
            },
          ]
        : [];
    });
  }

  const isOverdue = (charge: Pick<BillingChargeAttributes, 'status' | 'dueDate' | 'balance'>) =>
    OWING.includes(charge.status) && charge.balance > 0 && charge.dueDate < today();

  async function chargesOf(documents: Doc<BillingChargeAttributes>[]): Promise<Charge[]> {
    const organizations = await organizationRefs(documents.map((charge) => charge.organizationId));
    return documents.map((charge) => {
      const organization = organizations.get(String(charge.organizationId));
      return {
        id: String(charge._id),
        number: charge.number,
        kind: charge.kind ?? 'monthly',
        organization: {
          id: String(charge.organizationId),
          razonSocial: organization?.razonSocial ?? '—',
          rnc: organization?.rnc ?? '',
        },
        period: charge.period,
        ...(charge.cycleStart && { cycleStart: charge.cycleStart }),
        lines: charge.lines.map((line) => ({
          kind: line.kind,
          description: line.description,
          // Lines stored before charges had quantities are of one.
          quantity: line.quantity ?? 1,
          amount: line.amount,
          ...(line.discount && {
            discount: {
              kind: line.discount.kind,
              value: line.discount.value,
              amount: line.discount.amount,
            },
          }),
        })),
        subtotal: charge.subtotal,
        tax: charge.tax,
        itbis: charge.itbis,
        total: charge.total,
        paidAmount: charge.paidAmount,
        balance: charge.balance,
        status: charge.status,
        overdue: isOverdue(charge),
        dueDate: charge.dueDate,
        ...(charge.notifiedAt && { notifiedAt: charge.notifiedAt.toISOString() }),
        ...(charge.voidedAt && { voidedAt: charge.voidedAt.toISOString() }),
        ...(charge.voidReason && { voidReason: charge.voidReason }),
        createdAt: charge.createdAt.toISOString(),
        createdBy: charge.createdBy,
      };
    });
  }

  async function paymentsOf(documents: Doc<BillingPaymentAttributes>[]): Promise<Payment[]> {
    const [organizations, charges, statuses] = await Promise.all([
      organizationRefs(documents.map((payment) => payment.organizationId)),
      BillingCharge.find({ _id: { $in: documents.map((payment) => payment.chargeId) } }).select(
        'number',
      ),
      documentStatuses(
        documents.flatMap((payment) =>
          [payment.ecf?.documentId, payment.reversal?.creditNote?.documentId].filter(
            (id): id is Types.ObjectId => !!id,
          ),
        ),
      ),
    ]);
    const numbers = new Map(charges.map((charge) => [String(charge._id), charge.number]));
    const reasons = await dgiiReasons(
      [...statuses]
        .filter(([, status]) => status === 'rejected' || status === 'unresolved')
        .map(([id]) => new Types.ObjectId(id)),
    );
    const ecfOf = (ref?: { documentId: Types.ObjectId; encf: string } | null) =>
      ref && {
        documentId: String(ref.documentId),
        encf: ref.encf,
        status: (statuses.get(String(ref.documentId)) ?? 'signed') as never,
        ...(reasons.get(String(ref.documentId))?.length && {
          messages: reasons.get(String(ref.documentId)),
        }),
      };
    return documents.map((payment) => ({
      id: String(payment._id),
      charge: {
        id: String(payment.chargeId),
        number: numbers.get(String(payment.chargeId)) ?? '—',
      },
      organization: {
        id: String(payment.organizationId),
        razonSocial: organizations.get(String(payment.organizationId))?.razonSocial ?? '—',
      },
      amount: payment.amount,
      paidAt: payment.paidAt.toISOString(),
      method: payment.method,
      ...(payment.reference && { reference: payment.reference }),
      ...(payment.notes && { notes: payment.notes }),
      source: payment.source,
      status: payment.status,
      ...(payment.recordedBy && { recordedBy: payment.recordedBy }),
      ...(payment.ecf && { ecf: ecfOf(payment.ecf)! }),
      ...(payment.ecfError && payment.status === 'recorded' && { ecfError: payment.ecfError }),
      ...(payment.emailedAt && { emailedAt: payment.emailedAt.toISOString() }),
      ...(payment.reversal && {
        reversal: {
          at: payment.reversal.at.toISOString(),
          reason: payment.reversal.reason,
          ...(payment.reversal.by && { by: payment.reversal.by }),
          ...(payment.reversal.creditNote && { creditNote: ecfOf(payment.reversal.creditNote)! }),
        },
      }),
      createdAt: payment.createdAt.toISOString(),
    }));
  }

  /** Organizations as the Billing section lists them: what each pays, and what it owes. */
  async function billingOrganizationsOf(
    organizations: OrganizationDocument[],
  ): Promise<BillingOrganization[]> {
    const issuerId = await issuer.organizationId();
    const prices = await currentPrices();
    const owed = await BillingCharge.aggregate<{ _id: Types.ObjectId; balance: number }>([
      {
        $match: {
          organizationId: { $in: organizations.map((organization) => organization._id) },
          status: { $in: OWING },
        },
      },
      { $group: { _id: '$organizationId', balance: { $sum: '$balance' } } },
    ]);
    const balances = new Map(owed.map(({ _id, balance }) => [String(_id), balance]));
    const owners = await ownerEmails(organizations.map((organization) => organization._id));
    return organizations.map((organization) => {
      const prepaid = isPrepaid(organization, issuerId);
      const notCharged = prepaid ? 'card' : notChargedReason(organization, issuerId);
      const discount = planDiscountOf(organization);
      return {
        id: String(organization._id),
        razonSocial: organization.razonSocial,
        rnc: organization.rnc,
        plan: organization.plan,
        billingInterval: organization.billingInterval,
        ...(organization.contract && { contractedPrice: organization.contract.monthlyPrice }),
        ...(discount && { discount }),
        ...(organization.billing?.email && { billingEmail: organization.billing.email }),
        ...((organization.billing?.email ||
          organization.email ||
          owners.get(String(organization._id))) && {
          contactEmail:
            organization.billing?.email ||
            organization.email ||
            owners.get(String(organization._id)),
        }),
        paused: !!organization.billing?.paused,
        manual: !!organization.billing?.manual,
        ...toAccountLock(organization),
        isActive: organization.isActive,
        ...(notCharged && { notCharged }),
        ...(prepaid && {
          access: accessOf(organization, now(), isFreePlan(organization, prices)).status,
        }),
        ...(prepaid &&
          organization.term && { paidThrough: organization.term.paidThrough.toISOString() }),
        ...(organization.cancellationRequest && {
          cancellationRequestedAt: organization.cancellationRequest.requestedAt.toISOString(),
        }),
        ...(organization.customPlanRequest && {
          customPlanRequest: {
            transactions: organization.customPlanRequest.transactions,
            requestedAt: organization.customPlanRequest.requestedAt.toISOString(),
          },
        }),
        packs: organization.packBalance ?? 0,
        balance: Math.round((balances.get(String(organization._id)) ?? 0) * 100) / 100,
      };
    });
  }

  return {
    chargesOf,
    paymentsOf,
    isOverdue,

    async charge(id: Types.ObjectId) {
      const charge = await BillingCharge.findById(id).lean();
      if (!charge) return null;
      const [[mapped], payments] = await Promise.all([
        chargesOf([charge as Doc<BillingChargeAttributes>]),
        BillingPayment.find({ chargeId: id }).sort({ createdAt: 1, _id: 1 }).lean(),
      ]);
      return {
        charge: mapped!,
        payments: await paymentsOf(payments),
      };
    },

    async listCharges(filters: ChargeFilters, page: number) {
      const query = {
        ...(filters.status &&
          CHARGE_STATUSES.includes(filters.status) && { status: filters.status }),
        ...(filters.period && { period: filters.period }),
        ...(filters.organizationId && { organizationId: filters.organizationId }),
        ...(filters.overdue && {
          status: { $in: OWING },
          balance: { $gt: 0 },
          dueDate: { $lt: today() },
        }),
      };
      const { skip, limit } = pageWindow(page, BILLING_PAGE_SIZE);
      const [documents, total] = await Promise.all([
        BillingCharge.find(query).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
        BillingCharge.countDocuments(query),
      ]);
      return {
        page,
        pageSize: BILLING_PAGE_SIZE,
        total,
        items: await chargesOf(documents),
      };
    },

    async listPayments(
      filters: { status?: 'recorded' | 'reversed'; ecf?: 'missing' },
      page: number,
    ) {
      const query = {
        ...(filters.status && { status: filters.status }),
        ...(filters.ecf === 'missing' && { status: 'recorded' as const, ecf: { $exists: false } }),
      };
      const { skip, limit } = pageWindow(page, BILLING_PAGE_SIZE);
      const [documents, total] = await Promise.all([
        BillingPayment.find(query).sort({ paidAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
        BillingPayment.countDocuments(query),
      ]);
      return {
        page,
        pageSize: BILLING_PAGE_SIZE,
        total,
        items: await paymentsOf(documents),
      };
    },

    /** What Organizations asked for that an operator has to answer, oldest first. */
    async requests(): Promise<BillingRequest[]> {
      const organizations = await Organization.find({
        $or: [{ customPlanRequest: { $exists: true } }, { cancellationRequest: { $exists: true } }],
      }).select('razonSocial rnc customPlanRequest cancellationRequest');
      const ref = (organization: (typeof organizations)[number]) => ({
        id: String(organization._id),
        razonSocial: organization.razonSocial,
        rnc: organization.rnc,
      });
      return organizations
        .flatMap((organization): BillingRequest[] => [
          ...(organization.customPlanRequest
            ? [
                {
                  kind: 'custom_plan' as const,
                  organization: ref(organization),
                  requestedAt: organization.customPlanRequest.requestedAt.toISOString(),
                  transactions: organization.customPlanRequest.transactions,
                },
              ]
            : []),
          ...(organization.cancellationRequest
            ? [
                {
                  kind: 'cancellation' as const,
                  organization: ref(organization),
                  requestedAt: organization.cancellationRequest.requestedAt.toISOString(),
                },
              ]
            : []),
        ])
        .concat(await transferRequests())
        .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
    },

    async overview(): Promise<BillingOverview> {
      const period = dominicanPeriod(now());
      const bounds = periodBounds(period);
      const owed = { status: { $in: OWING }, balance: { $gt: 0 } };
      const sums = (filter: object) =>
        BillingCharge.aggregate<{ _id: null; balance: number; count: number }>([
          { $match: filter },
          { $group: { _id: null, balance: { $sum: '$balance' }, count: { $sum: 1 } } },
        ]);
      const [
        outstanding,
        overdue,
        collected,
        notIssued,
        withEcf,
        resolved,
        customPlans,
        cancellations,
        transfers,
      ] = await Promise.all([
        sums(owed),
        sums({ ...owed, dueDate: { $lt: today() } }),
        BillingPayment.aggregate<{ _id: null; amount: number; count: number }>([
          { $match: { status: 'recorded', paidAt: { $gte: bounds.start, $lt: bounds.end } } },
          { $group: { _id: null, amount: { $sum: '$amount' }, count: { $sum: 1 } } },
        ]),
        BillingPayment.countDocuments({ status: 'recorded', ecf: { $exists: false } }),
        BillingPayment.find({ status: 'recorded', ecf: { $exists: true } })
          .select('ecf')
          .lean(),
        issuer.resolve(),
        Organization.countDocuments({ customPlanRequest: { $exists: true } }),
        Organization.countDocuments({ cancellationRequest: { $exists: true } }),
        TransferRequest.countDocuments({ status: 'pending' }),
      ]);
      const statuses = await documentStatuses(withEcf.map((payment) => payment.ecf!.documentId));
      const round = (amount = 0) => Math.round(amount * 100) / 100;
      return {
        period,
        outstanding: { balance: round(outstanding[0]?.balance), count: outstanding[0]?.count ?? 0 },
        overdue: { balance: round(overdue[0]?.balance), count: overdue[0]?.count ?? 0 },
        collectedThisMonth: {
          amount: round(collected[0]?.amount),
          count: collected[0]?.count ?? 0,
        },
        ecf: {
          notIssued,
          needAttention: [...statuses.values()].filter((status) =>
            ['rejected', 'unresolved'].includes(status),
          ).length,
        },
        requests: customPlans + cancellations + transfers,
        issuer: resolved.issuer,
      };
    },

    async listOrganizations(search: string | undefined, page: number) {
      const query = search
        ? { $or: [{ razonSocial: containsPattern(search) }, { rnc: containsPattern(search) }] }
        : {};
      const { skip, limit } = pageWindow(page, BILLING_PAGE_SIZE);
      const [organizations, total] = await Promise.all([
        Organization.find(query).sort({ razonSocial: 1, _id: 1 }).skip(skip).limit(limit),
        Organization.countDocuments(query),
      ]);
      return {
        page,
        pageSize: BILLING_PAGE_SIZE,
        total,
        items: await billingOrganizationsOf(organizations),
      };
    },

    billingOrganizationsOf,
  };
}

export type BillingReads = ReturnType<typeof createBillingReads>;
export type { ChargeDocument };
