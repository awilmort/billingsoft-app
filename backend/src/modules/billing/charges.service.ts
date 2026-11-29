import { pricedPlanOf, type ChargeLine, type RunBillingResponse } from '@billingsoft/shared';
import mongoose, { type HydratedDocument, type Types } from 'mongoose';
import { addDays, dominicanDate } from '../../lib/dominicanTime';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { isPartnerPlan } from '../organizations/apiAccess';
import { Organization } from '../organizations/organization.model';
import { cycleAnchorOf, isPrepaid } from '../subscriptions/entitlement';
import { transactionsInWindows } from '../subscriptions/usage';
import { BillingCharge, type BillingChargeAttributes } from './billingCharge.model';
import { BillingPayment } from './billingPayment.model';
import { customerLines, planLines, prorationLines } from './chargeLines';
import { chargeTotals, periodLabelEs, pesos } from './chargeMath';
import { nextSequence } from './counter.model';
import { cycleIndexAt, cycleStartDate, cycleWindow } from './cycles';
import { releaseOverdueLock } from './locks';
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
  | { kind: 'proration'; customerId: Types.ObjectId };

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
 * month after (`cycles.ts`), with the extra transactions of the cycle before. The run makes each
 * charge when its cycle has started, once (idempotent, so running again, or after the server was
 * down, makes only what is missing); a partner is charged for its customers' plans too. A charge is
 * an amount to collect; the e-CF is issued when a payment is recorded.
 */
export function createCharges({ logger, now, emailSender, appOrigin }: ChargesDependencies) {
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
      await emailSender.send(
        brandedEmail(
          to,
          `Cobro ${charge.number} — ${periodLabelEs(charge.period)}`,
          {
            preheader: `Total a pagar ${pesos(charge.total)}, hasta el ${charge.dueDate}.`,
            heading: `Cobro de ${periodLabelEs(charge.period)}`,
            paragraphs: [
              `Este es el detalle de la suscripción de ${organization.razonSocial} a BillingSoft.`,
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

    const monthly = identity.kind === 'monthly';
    const anchorAt = monthly ? anchorOf(identity.subject) : undefined;
    const key = monthly
      ? { subjectId: identity.subject._id, anchorAt, cycleIndex: identity.index }
      : { externalKey: `proration:${String(identity.customerId)}` };
    const start = monthly ? cycleStartDate(anchorAt!, identity.index) : dominicanDate(now());
    const body = {
      organizationId: payer._id,
      number: `COB-${String(await nextSequence('billingCharge')).padStart(6, '0')}`,
      kind: identity.kind,
      ...key,
      ...(monthly && { cycleStart: start }),
      period: start.slice(0, 7),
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
   * plan, and the extras of the cycle before. A partner is charged once a month for everything: its
   * platform fee, the plan of each of its active customers (one line for each plan, with how many
   * are on it) and what its new customers owe for the days they were added part-way through its
   * cycle, if that was left for this charge. A customer joins the first charge that starts after it
   * was added. Answers why none was made when none was.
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
      // Customers added before this cycle began; those added since are charged for the days of the
      // cycle they were added in, and are in the next one.
      const customers = partner
        ? await Organization.find({
            partnerId: unit._id,
            isActive: true,
            createdAt: { $lt: cycleStart },
          }).sort({ createdAt: 1, _id: 1 })
        : [];
      const owing = partner
        ? await Organization.find({ partnerId: unit._id, pendingProration: { $exists: true } })
        : [];
      // The extras of the cycle before, which is over: they are known by now.
      const previous = index > 0 ? cycleWindow(anchor, index - 1) : null;
      const used = previous
        ? await transactionsInWindows(
            [unit, ...customers].map((member) => ({ id: member._id, ...previous })),
            { reason: 'charge an Organization for a cycle', actor: options.actor, logger },
          )
        : new Map<string, number>();
      const lines = [
        ...planLines({
          organization: unit,
          interval: unit.billingInterval,
          anchor,
          index,
          used: previous ? [used.get(String(unit._id)) ?? 0] : [],
          prices,
        }),
        ...customerLines({
          customers: customers.map((customer) => ({
            customer,
            used: used.get(String(customer._id)) ?? 0,
          })),
          anchor,
          index,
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
   * Charges a partner at once for a customer it just added: the days left in the partner's cycle,
   * prorated (`customer.pendingProration`, which this charge settles). Once per customer. Answers
   * `null` when the partner is not charged now (a trial, paused, inactive): the customer's
   * proration stays pending for the partner's next monthly charge.
   */
  async function chargeProration(
    partner: OrganizationDocument,
    customer: OrganizationDocument,
    options: GenerateOptions,
  ): Promise<ChargeDocument | null> {
    const proration = customer.pendingProration;
    if (!proration || !partner.isActive || partner.trialEndsAt || partner.billing?.paused) {
      return null;
    }
    const { document } = await persist(
      { kind: 'proration', customerId: customer._id },
      partner,
      prorationLines([proration]),
      { ...options, notify: false },
      [customer._id],
    );
    return document;
  }

  return {
    generate,
    chargeProration,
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
