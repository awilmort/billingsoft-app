import { pricedPlanOf, type ChargeLine, type RunBillingResponse } from '@billingsoft/shared';
import mongoose, { type HydratedDocument, type Types } from 'mongoose';
import {
  addDays,
  dominicanDate,
  dominicanMidnight,
  dominicanPeriod,
} from '../../lib/dominicanTime';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { isPartnerPlan } from '../organizations/apiAccess';
import { Organization } from '../organizations/organization.model';
import { billingOf } from '../subscriptions/billing';
import { cycleAnchorOf, isPrepaid } from '../subscriptions/entitlement';
import { transactionsInWindows } from '../subscriptions/usage';
import { BillingCharge, type BillingChargeAttributes } from './billingCharge.model';
import { BillingPayment } from './billingPayment.model';
import {
  customerLines,
  extrasLine,
  planLines,
  prorationLines,
  type MonthUsage,
} from './chargeLines';
import { chargeTotals, periodLabelEs, pesos } from './chargeMath';
import { nextSequence } from './counter.model';
import { cycleIndexAt, cycleStartDate, cycleWindow } from './cycles';
import { releaseOverdueLock } from './locks';
import type { ClosedContract } from './contractClosing';
import { extrasPeriodOf, nextPeriod, periodsFrom, usageWindow } from './usageMonths';
import { closeTransfers } from './transferRequest.model';
import { currentPrices } from './planPrices';
import { billingRecipient } from './recipient';
import { getBillingSettings } from './settings';

export type ChargeDocument = HydratedDocument<BillingChargeAttributes>;

/** Why an Organization's plan is never charged to anyone by the run, whatever else is true of it. */
export type NotChargedReason = 'trial' | 'custom' | 'partner_customer' | 'issuer';

/**
 * Why `organization` is not charged by BillingSoft itself, if it is not: it is on a trial (nothing
 * is charged until an operator ends it), its plan is quoted (a custom plan with no contract), a
 * partner provisioned it (the partner pays for it), or it is BillingSoft's own Organization, which
 * does not charge itself.
 */
export function notChargedReason(
  organization: Pick<
    OrganizationDocument,
    '_id' | 'plan' | 'partnerId' | 'trialEndsAt' | 'contract'
  >,
  issuerId?: string | null,
): NotChargedReason | undefined {
  if (issuerId && String(organization._id) === issuerId) return 'issuer';
  if (organization.partnerId) return 'partner_customer';
  if (organization.trialEndsAt) return 'trial';
  if (!pricedPlanOf(organization.plan) && !organization.contract?.transactions) return 'custom';
  return undefined;
}

/** What identifies a charge, so that making it twice makes it once. */
type Identity =
  | { kind: 'monthly'; subject: OrganizationDocument; index: number }
  | { kind: 'settlement'; subjectId: Types.ObjectId; startedAt: Date; period: string };

/**
 * Whether a customer was added by the moment `when` names: when it was created, or when it began to
 * be billed (`billableSince`), if that was later.
 */
const addedBefore = (when: { $lte: Date } | { $lt: Date }) => ({
  $or: [{ billableSince: { $exists: false }, createdAt: when }, { billableSince: when }],
});

/**
 * The Organizations whose prorated days `partnerId` owes at `at`: its customers, and those that
 * were when they were added and have left since.
 */
export const owingProration = (partnerId: Types.ObjectId, at: Date) => ({
  'pendingProration.since': { $lte: at },
  $or: [
    { partnerId, 'pendingProration.payerId': { $exists: false } },
    { 'pendingProration.payerId': partnerId },
  ],
});

/** The day the plan started, which every cycle after starts on again. */
const anchorOf = (organization: OrganizationDocument): Date => cycleAnchorOf(organization, false);

export interface ChargesDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
}

/** What making an Organization's charges came to. */
export interface GenerateResult {
  /** The charges this call made, oldest first. */
  created: ChargeDocument[];
  /** The latest charge the Organization has for its current plan, if it has one. */
  latest: ChargeDocument | null;
  /** Why this call made none: they all existed, nothing was owed, or it is not charged. */
  reason?: 'exists' | 'nothing_to_charge' | 'not_chargeable';
}

export interface GenerateOptions {
  /** Who asked: an operator's `platform:<id>`, or `system:billing`. */
  actor: string;
  /** Email the payer about each new charge (default). Never fails the charge. */
  notify?: boolean;
  /** The run leaves a paused Organization out; an operator generating one by hand may not. */
  respectPause?: boolean;
  /** BillingSoft's own Organization, which is never charged; read when not given. */
  issuerId?: string | null;
}

/**
 * BillingSoft's own charges (BILLINGSOFT_ARCHITECTURE.md §4.6) for everything not paid by card, which
 * charges itself: every plan is charged in advance, on the day it starts and the same day every
 * month after (`cycles.ts`), with the extra transactions of the calendar month before
 * (`usageMonths.ts`). The run makes each
 * charge when its cycle has started, once (idempotent, so running again, or after the server was
 * down, makes only what is missing); a partner is charged for its customers' plans too. A charge is
 * an amount to collect; the e-CF is issued when a payment is recorded.
 */
export function createCharges({ logger, now, emailSender, appOrigin }: ChargesDependencies) {
  /** What names a charge, so that making it twice makes it once, and the period it is for. */
  function describe(identity: Identity): {
    key: Record<string, unknown>;
    cycleStart?: string;
    period: string;
  } {
    switch (identity.kind) {
      case 'monthly': {
        const anchorAt = anchorOf(identity.subject);
        const cycleStart = cycleStartDate(anchorAt, identity.index);
        return {
          key: { subjectId: identity.subject._id, anchorAt, cycleIndex: identity.index },
          cycleStart,
          period: cycleStart.slice(0, 7),
        };
      }
      case 'settlement':
        return {
          key: {
            externalKey: `settlement:${String(identity.subjectId)}:${identity.startedAt.getTime()}`,
          },
          period: identity.period,
        };
    }
  }

  /** The id of BillingSoft's own Organization, named by the RNC the API was told. */
  async function issuerOrganizationId(rnc?: string): Promise<string | null> {
    if (!rnc) return null;
    const organization = await Organization.findOne({ rnc }).select('_id');
    return organization ? String(organization._id) : null;
  }

  /** Tells the Organization what it owes and how to pay. A failure is logged, never thrown. */
  async function notify(charge: ChargeDocument): Promise<boolean> {
    const organization = await Organization.findById(charge.organizationId);
    const to = organization && (await billingRecipient(organization));
    if (!organization || !to) return false;
    try {
      const { paymentInstructions, receiptPhone } = await getBillingSettings();
      const settlement = charge.kind === 'settlement';
      await emailSender.send(
        brandedEmail(
          to,
          settlement
            ? `Cobro ${charge.number} — transacciones adicionales`
            : `Cobro ${charge.number} — ${periodLabelEs(charge.period)}`,
          {
            preheader: `Total a pagar ${pesos(charge.total)}, hasta el ${charge.dueDate}.`,
            heading: settlement
              ? 'Cobro de transacciones adicionales'
              : `Cobro de ${periodLabelEs(charge.period)}`,
            paragraphs: [
              settlement
                ? `Un plan de ${organization.razonSocial} terminó o cambió. Este cobro es por las transacciones que emitió más allá de las que incluía, y que ningún cobro mensual va a incluir.`
                : `Este es el detalle de la suscripción de ${organization.razonSocial} a BillingSoft.`,
              ...charge.lines.map(
                (line) =>
                  `${line.description}${line.quantity > 1 ? ` — cantidad: ${line.quantity}` : ''}: ${pesos(line.amount)}`,
              ),
              `Subtotal ${pesos(charge.subtotal)}${charge.itbis > 0 ? `, ITBIS ${pesos(charge.itbis)}` : ''}. Total a pagar: ${pesos(charge.total)}.`,
              `Fecha límite de pago: ${charge.dueDate.split('-').reverse().join('/')}.`,
              ...(paymentInstructions ? [`Cómo pagar: ${paymentInstructions}`] : []),
              ...(paymentInstructions && receiptPhone
                ? [`Envíe el comprobante de su transferencia al ${receiptPhone}.`]
                : []),
              'Al recibir su pago le enviaremos el comprobante fiscal electrónico (e-CF) por este medio.',
            ],
          },
          appOrigin,
        ),
      );
      await BillingCharge.updateOne({ _id: charge._id }, { $set: { notifiedAt: now() } });
      return true;
    } catch (err) {
      logger.warn({ err, charge: charge.number }, 'Could not email a charge');
      return false;
    }
  }

  /**
   * Saves `lines` as the charge `identity` names, to `payer`, and tells the payer unless told not
   * to. Two runs at once make one: the other saved first. `settles` are the customers whose pending
   * proration these lines carry: it is cleared with the charge, or not at all.
   */
  async function persist(
    identity: Identity,
    payer: OrganizationDocument,
    lines: ChargeLine[],
    options: GenerateOptions,
    settles: Types.ObjectId[] = [],
  ): Promise<{ document: ChargeDocument | null; created: boolean }> {
    if (lines.length === 0) return { document: null, created: false };
    const settings = await getBillingSettings();
    const totals = chargeTotals(
      lines.map((line) => line.amount),
      settings.tax,
    );
    if (totals.total <= 0) return { document: null, created: false };

    const { key, cycleStart, period } = describe(identity);
    const body = {
      organizationId: payer._id,
      number: `COB-${String(await nextSequence('billingCharge')).padStart(6, '0')}`,
      kind: identity.kind,
      ...key,
      ...(cycleStart && { cycleStart }),
      period,
      lines,
      ...totals,
      tax: settings.tax,
      paidAmount: 0,
      balance: totals.total,
      status: 'open' as const,
      dueDate: addDays(dominicanDate(now()), settings.dueDays),
      createdBy: options.actor,
    };
    let document: ChargeDocument;
    try {
      document = await mongoose.connection.transaction(async (session) => {
        const [created] = await BillingCharge.create([body], { session });
        if (settles.length > 0) {
          await Organization.updateMany(
            { _id: { $in: settles } },
            { $unset: { pendingProration: 1 } },
            { session },
          );
        }
        return created!;
      });
    } catch (err) {
      const raced =
        (err as { code?: number }).code === 11000 &&
        (await BillingCharge.findOne({ ...key, isCurrent: true, kind: identity.kind }));
      if (raced) return { document: raced, created: false };
      throw err;
    }
    if (options.notify !== false) await notify(document);
    return { document, created: true };
  }

  /**
   * Makes the charges `unit`'s plan is owed for the cycles that have started and have none: the
   * plan, and the extras of the calendar month before. A partner is charged once a month for everything: its
   * platform fee, the plan of each of its active customers (one line for each plan, with how many
   * are on it) and what its new customers owe for the days they were added part-way through its
   * cycle, which always wait for this charge. A customer joins the first charge that starts after
   * it was added, and the first charge has every customer the partner had when it started to pay.
   * Answers why none was made when none was.
   */
  async function generate(
    unit: OrganizationDocument,
    options: GenerateOptions,
  ): Promise<GenerateResult> {
    const nothing = (reason: NonNullable<GenerateResult['reason']>): GenerateResult => ({
      created: [],
      latest: null,
      reason,
    });
    const issuerId = options.issuerId ?? null;
    // What a card charges by itself, an inactive Organization, one with no price, and a partner's
    // customer (its partner is charged) are not here.
    if (
      !unit.isActive ||
      unit.partnerId ||
      isPrepaid(unit, issuerId) ||
      (issuerId && String(unit._id) === issuerId) ||
      (!pricedPlanOf(unit.plan) && !unit.contract?.transactions) ||
      unit.trialEndsAt ||
      (options.respectPause && unit.billing?.paused)
    ) {
      return nothing('not_chargeable');
    }

    const anchor = anchorOf(unit);
    const key = {
      subjectId: unit._id,
      anchorAt: anchor,
      isCurrent: true,
      kind: 'monthly' as const,
    };
    const last = await BillingCharge.findOne(key).sort({ cycleIndex: -1 });
    const through = cycleIndexAt(anchor, now());
    const first = last ? (last.cycleIndex ?? -1) + 1 : 0;
    if (through < first)
      return { created: [], latest: last, reason: last ? 'exists' : 'nothing_to_charge' };

    const prices = await currentPrices();
    const partner = isPartnerPlan(unit.plan);
    const created: ChargeDocument[] = [];
    let latest = last;
    for (let index = first; index <= through; index++) {
      const cycleStart = cycleWindow(anchor, index).start;
      // Customers added before this cycle began, which for the first is the moment the partner
      // started to pay: all it already had are in it. Those added since are charged for the days of
      // the cycle they were added in, and are in the next one.
      const customers = partner
        ? await Organization.find({
            partnerId: unit._id,
            isActive: true,
            sandbox: { $ne: true },
            ...addedBefore(index === 0 ? { $lte: anchor } : { $lt: cycleStart }),
          }).sort({ createdAt: 1, _id: 1 })
        : [];
      const owing = partner ? await Organization.find(owingProration(unit._id, now())) : [];
      // Linked customers whose own paid term still runs: the partner owes only what they issue
      // beyond their plan.
      const stillPaid = partner
        ? await Organization.find({
            partnerId: unit._id,
            isActive: true,
            linkedAt: { $lt: cycleStart },
            billableSince: { $gte: cycleStart },
          }).sort({ createdAt: 1, _id: 1 })
        : [];
      // The extras of the calendar month before the cycle starts, which is over: each member's
      // transactions are counted from the day its own plan started, if that was in it.
      const extrasPeriod = extrasPeriodOf(anchor, index);
      const windowOf = (member: OrganizationDocument) =>
        usageWindow(cycleAnchorOf(member, false), extrasPeriod!);
      const used = extrasPeriod
        ? await transactionsInWindows(
            [unit, ...customers, ...stillPaid].map((member) => ({
              id: member._id,
              ...windowOf(member),
            })),
            { reason: 'charge an Organization for a cycle', actor: options.actor, logger },
          )
        : new Map<string, number>();
      const lines = [
        ...planLines({
          organization: unit,
          interval: unit.billingInterval,
          anchor,
          index,
          months: extrasPeriod
            ? [{ window: windowOf(unit), used: used.get(String(unit._id)) ?? 0 }]
            : [],
          prices,
        }),
        ...customerLines({
          customers: [...customers, ...stillPaid].map((customer) => ({
            customer,
            used: used.get(String(customer._id)) ?? 0,
            planPaid: stillPaid.includes(customer),
          })),
          anchor,
          index,
          extrasPeriod,
          prices,
        }),
        ...prorationLines(owing.map((customer) => customer.pendingProration!)),
      ];
      const result = await persist(
        { kind: 'monthly', subject: unit, index },
        unit,
        lines,
        options,
        owing.map((customer) => customer._id),
      );
      if (result.document) latest = result.document;
      if (result.created) created.push(result.document!);
    }
    return {
      created,
      latest,
      ...(created.length === 0 && {
        reason: latest ? ('exists' as const) : ('nothing_to_charge' as const),
      }),
    };
  }

  /**
   * The first month (`YYYY-MM`) of the contract `closed` that no charge carries the extra
   * transactions of yet. A charge carries the month before its cycle starts, so it is the month
   * after the last one a charge carried; the month the contract started in when none did. Voided
   * charges carried nothing. A partner's customer is in its partner's charges, from the first
   * cycle that started after it was added.
   */
  async function firstUnbilledPeriod(
    unit: OrganizationDocument,
    closed: ClosedContract,
    partner: OrganizationDocument | null,
  ): Promise<string> {
    const started = dominicanPeriod(closed.startedAt);
    if (partner) {
      const anchorAt = cycleAnchorOf(partner, false);
      const last = await BillingCharge.findOne({
        subjectId: partner._id,
        anchorAt,
        kind: 'monthly',
        isCurrent: true,
        cycleStart: { $lte: dominicanDate(closed.endedAt) },
      }).sort({ cycleIndex: -1 });
      const carried =
        !!last?.cycleStart &&
        (last.cycleIndex ?? 0) >= 1 &&
        (unit.linkedAt ?? unit.billableSince ?? unit.createdAt) <
          dominicanMidnight(last.cycleStart);
      return carried ? nextPeriod(extrasPeriodOf(anchorAt, last.cycleIndex!)!) : started;
    }
    const last = await BillingCharge.findOne({
      subjectId: unit._id,
      anchorAt: closed.startedAt,
      kind: 'monthly',
      isCurrent: true,
    }).sort({ cycleIndex: -1 });
    return last && (last.cycleIndex ?? 0) >= 1
      ? nextPeriod(extrasPeriodOf(closed.startedAt, last.cycleIndex!)!)
      : started;
  }

  /**
   * Charges the transactions `unit` issued beyond the plan of `closed`, which ended, in a charge of
   * its own: every month from the first no charge carries to the day it ended, each against what
   * the plan included, the day it ended included if it was deactivated. To the payer: the
   * Organization, or its partner. Nothing is charged to a payer on a trial or paused, nor when
   * there are no extras. Once for each contract: the charge is named by it.
   */
  async function settleOne(
    unit: OrganizationDocument,
    closed: ClosedContract,
    options: GenerateOptions,
  ): Promise<ChargeDocument | null> {
    const payerId = closed.payerId ?? unit.partnerId ?? unit._id;
    const partner = payerId.equals(unit._id) ? null : await Organization.findById(payerId);
    const payer = payerId.equals(unit._id) ? unit : partner;
    if (
      !payer ||
      payer.trialEndsAt ||
      (options.respectPause && payer.billing?.paused) ||
      (options.issuerId && String(payer._id) === options.issuerId)
    ) {
      return null;
    }
    const lastPeriod = addDays(closed.endsOn, -1).slice(0, 7);
    const until = dominicanMidnight(closed.endsOn);
    const months: MonthUsage[] = [];
    for (const period of periodsFrom(
      await firstUnbilledPeriod(unit, closed, partner),
      lastPeriod,
    )) {
      const window = usageWindow(closed.startedAt, period, until);
      if (window.end <= window.start) continue;
      const counts = await transactionsInWindows([{ id: unit._id, ...window }], {
        reason: 'settle the transactions of a plan that ended',
        actor: options.actor,
        logger,
      });
      months.push({ window, used: counts.get(String(unit._id)) ?? 0 });
    }
    const billing = billingOf(
      {
        plan: closed.plan,
        billingInterval: 'monthly',
        partnerId: partner?._id,
        contract: {
          monthlyPrice: closed.monthlyPrice,
          ...(closed.transactions && { transactions: closed.transactions }),
          startedAt: closed.startedAt,
        },
      },
      0,
      await currentPrices(),
    );
    const line = extrasLine(billing, months, unit.razonSocial);
    if (!line) return null;
    const { document, created } = await persist(
      { kind: 'settlement', subjectId: unit._id, startedAt: closed.startedAt, period: lastPeriod },
      payer,
      [line],
      options,
    );
    return created ? document : null;
  }

  /**
   * Settles the contracts `unit` had that ended (`Organization.closedContracts`), oldest first,
   * and answers the charges it made. Each is kept until it is settled: a failure leaves it for the
   * next run, and the charge being named by its contract, settling twice makes one.
   */
  async function settle(
    unit: OrganizationDocument,
    options: GenerateOptions,
  ): Promise<ChargeDocument[]> {
    const made: ChargeDocument[] = [];
    const closing = [...(unit.closedContracts ?? [])].sort(
      (a, b) => a.startedAt.getTime() - b.startedAt.getTime(),
    );
    for (const closed of closing) {
      const charge = await settleOne(unit, closed, options);
      if (charge) made.push(charge);
      await Organization.updateOne(
        { _id: unit._id },
        { $pull: { closedContracts: { startedAt: closed.startedAt } } },
      );
    }
    return made;
  }

  return {
    generate,
    notify,
    issuerOrganizationId,

    /**
     * Makes every charge that is owed: for each Organization not paid by card, the cycles that have
     * started and have none. Idempotent. An Organization it fails for is left for the next run.
     */
    async run(actor: string, issuerRnc?: string): Promise<RunBillingResponse> {
      const summary = { created: 0, existing: 0, skipped: 0, failed: 0 };
      const issuerId = await issuerOrganizationId(issuerRnc);
      // Everything a card does not charge by itself: partners, their customers, Organizations an
      // operator bills by transfer, and custom contracts.
      const units = await Organization.find({
        isActive: true,
        trialEndsAt: null,
        'billing.paused': { $ne: true },
        $or: [
          { plan: 'partner' },
          { 'billing.manual': true },
          { 'contract.transactions': { $exists: true } },
        ],
        ...(issuerId && { _id: { $ne: issuerId } }),
      }).sort({ createdAt: 1, _id: 1 });
      for (const unit of units) {
        try {
          const result = await generate(unit, { actor, respectPause: true, issuerId });
          if (result.created.length > 0) summary.created += result.created.length;
          else if (result.reason === 'exists') summary.existing++;
          else summary.skipped++;
        } catch (err) {
          summary.failed++;
          logger.warn({ err, organizationId: String(unit._id) }, 'Could not charge');
        }
      }
      // What plans that ended, or were replaced, issued beyond what they included, which no next
      // charge will carry: whether or not the Organization is still active.
      const closing = await Organization.find({ 'closedContracts.0': { $exists: true } });
      for (const unit of closing) {
        try {
          summary.created += (await settle(unit, { actor, respectPause: true, issuerId })).length;
        } catch (err) {
          summary.failed++;
          logger.warn({ err, organizationId: String(unit._id) }, 'Could not settle');
        }
      }
      return summary;
    },

    /** Cancels a charge nobody has paid: an error in it, or an Organization that should not owe it. */
    async void(chargeId: Types.ObjectId, reason: string, by: string): Promise<ChargeDocument> {
      const charge = await BillingCharge.findById(chargeId);
      if (!charge) throw new AppError(404, 'NOT_FOUND', 'Cobro no encontrado.');
      if (charge.status === 'void') {
        throw new AppError(409, 'CONFLICT', 'Este cobro ya está anulado.');
      }
      if (charge.status === 'refunded') {
        throw new AppError(409, 'CONFLICT', 'Este cobro fue reembolsado: ya no debe nada.');
      }
      if (await BillingPayment.exists({ chargeId: charge._id, status: 'recorded' })) {
        throw new AppError(409, 'CONFLICT', 'Este cobro tiene pagos. Revierta los pagos primero.');
      }
      const voided = await BillingCharge.findOneAndUpdate(
        { _id: charge._id, status: { $ne: 'void' } },
        {
          $set: {
            status: 'void',
            isCurrent: false,
            voidedAt: now(),
            voidReason: `${reason} (${by})`.slice(0, 500),
          },
        },
        { returnDocument: 'after' },
      );
      if (!voided) throw new AppError(409, 'CONFLICT', 'El cobro cambió: vuelva a cargarlo.');
      // An Organization locked for this charge is let in again if nothing else is overdue.
      await closeTransfers(voided._id, now());
      await releaseOverdueLock(voided.organizationId, now());
      return voided;
    },
  };
}

export type Charges = ReturnType<typeof createCharges>;
