import {
  planChargeOf,
  pricedPlanOf,
  type ChargeLine,
  type MonthlyPrices,
  type PricedPlanId,
  type RunBillingResponse,
} from '@billingsoft/shared';
import type { HydratedDocument, Types } from 'mongoose';
import {
  addDays,
  dominicanDate,
  dominicanPeriod,
  periodBounds,
  previousPeriod,
} from '../../lib/dominicanTime';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { isPartnerPlan } from '../organizations/apiAccess';
import { Organization } from '../organizations/organization.model';
import { billingOf } from '../subscriptions/billing';
import { transactionsByOrganization } from '../subscriptions/usage';
import { BillingCharge, type BillingChargeAttributes } from './billingCharge.model';
import { BillingPayment } from './billingPayment.model';
import { annualTermStartsIn, chargeTotals, periodLabelEs, pesos, proration } from './chargeMath';
import { nextSequence } from './counter.model';
import { currentPrices } from './planPrices';
import { billingRecipient } from './recipient';
import { getBillingSettings } from './settings';

export type ChargeDocument = HydratedDocument<BillingChargeAttributes>;

const PLAN_NAME_ES: Record<PricedPlanId, string> = {
  essential: 'Esencial',
  pro: 'Pro',
  max: 'Max',
  partner: 'Socio',
};

/** Why the monthly run never charges an Organization, whatever else is true of it. */
export type NotChargedReason = 'trial' | 'custom' | 'partner_customer' | 'issuer';

/**
 * Why `organization` is not charged by BillingSoft, if it is not: it is on a trial (nothing is
 * charged until an operator ends it), its plan is quoted, a partner provisioned it (the partner
 * pays for it), or it is BillingSoft's own Organization, which does not charge itself.
 */
export function notChargedReason(
  organization: Pick<OrganizationDocument, '_id' | 'plan' | 'partnerId' | 'trialEndsAt'>,
  issuerId?: string | null,
): NotChargedReason | undefined {
  if (issuerId && String(organization._id) === issuerId) return 'issuer';
  if (organization.partnerId) return 'partner_customer';
  if (organization.trialEndsAt) return 'trial';
  if (!pricedPlanOf(organization.plan)) return 'custom';
  return undefined;
}

const shorten = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

/**
 * The lines one Organization's plan and extra transactions come to for `period`: the plan (a month,
 * prorated from the day it began in its first month, or a year in the month an annual term begins)
 * and the transactions beyond those it includes. For a partner's customer, `customer` names it on
 * each line: it is the partner that is charged.
 */
export function linesOf(input: {
  organization: OrganizationDocument;
  period: string;
  used: number;
  prices: MonthlyPrices;
  customer?: { id: string; razonSocial: string; rnc: string };
}): ChargeLine[] {
  const { organization, period, used, prices, customer } = input;
  const priced = pricedPlanOf(organization.plan);
  if (!priced) return [];
  const billing = billingOf(organization, used, prices);
  const startedAt = organization.contract?.startedAt ?? organization.createdAt;
  const subject = customer ? `Cliente ${shorten(customer.razonSocial, 80)} — ` : '';
  const label = periodLabelEs(period);
  const lines: ChargeLine[] = [];

  const share = proration(period, startedAt);
  const plan =
    organization.billingInterval === 'monthly'
      ? planChargeOf(priced, 'monthly', billing.discount, billing.monthlyPrice, share)
      : annualTermStartsIn(period, startedAt)
        ? planChargeOf(priced, 'annual', billing.discount, billing.monthlyPrice)
        : undefined;
  if (plan && plan.total > 0) {
    const discount = billing.discount && plan.discountAmount > 0 ? billing.discount : undefined;
    const prorated = organization.billingInterval === 'monthly' && share < 1;
    const product = customer
      ? ''
      : priced === 'partner'
        ? 'Tarifa de plataforma BillingSoft — '
        : 'Suscripción BillingSoft — ';
    const description =
      `${subject}${product}plan ${PLAN_NAME_ES[priced]}` +
      (organization.billingInterval === 'annual'
        ? `, pago anual (desde ${label})`
        : ` (${label})`) +
      (prorated ? `, proporcional ${Math.round(share * 100)}%` : '') +
      (discount
        ? `, descuento ${discount.kind === 'percent' ? `${discount.value}%` : pesos(discount.value)}`
        : '');
    lines.push({
      kind: 'plan',
      description,
      amount: plan.total,
      ...(discount && { discount: { ...discount, amount: plan.discountAmount } }),
      ...(prorated && { proration: share }),
      ...(customer && { customer }),
    });
  }
  if (billing.extra > 0 && billing.overageAmount && billing.overageUnitPrice) {
    lines.push({
      kind: 'overage',
      description: `${subject}${billing.extra} transacciones adicionales × ${pesos(billing.overageUnitPrice)} (${label})`,
      amount: billing.overageAmount,
      ...(customer && { customer }),
    });
  }
  return lines;
}

export interface ChargesDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
}

/** What generating a charge came to: the charge, and whether this call made it. */
export interface GenerateResult {
  /** The Organization's charge for the month, if it has one. */
  document: ChargeDocument | null;
  created: boolean;
  /** Why this call made none: it already had one, it owes nothing, or it is not charged. */
  reason?: 'exists' | 'nothing_to_charge' | 'not_chargeable';
}

export interface GenerateOptions {
  /** Who asked: an operator's `platform:<id>`, or `system:billing`. */
  actor: string;
  /** Email the Organization about the new charge (default). Never fails the charge. */
  notify?: boolean;
  /** The monthly run leaves a paused Organization out; an operator generating one by hand may not. */
  respectPause?: boolean;
  /** BillingSoft's own Organization, which is never charged; read when not given. */
  issuerId?: string | null;
}

/**
 * Monthly charges (BILLINGSOFT_ARCHITECTURE.md §4.6): what each Organization owes BillingSoft for a
 * month that has ended — its plan, its extra transactions, and, for a partner, its customers' plans
 * at the partner's price. Generated in arrears, once per Organization and month; the run is
 * idempotent, so running it again, or after the server was down, creates only what is missing.
 * A charge is an amount to collect; the e-CF is issued when a payment is recorded.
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
      const { paymentInstructions } = await getBillingSettings();
      await emailSender.send(
        brandedEmail(
          to,
          `Cobro ${charge.number} — ${periodLabelEs(charge.period)}`,
          {
            preheader: `Total a pagar ${pesos(charge.total)}, hasta el ${charge.dueDate}.`,
            heading: `Cobro de ${periodLabelEs(charge.period)}`,
            paragraphs: [
              `Este es el detalle de la suscripción de ${organization.razonSocial} a BillingSoft.`,
              ...charge.lines.map((line) => `${line.description}: ${pesos(line.amount)}`),
              `Subtotal ${pesos(charge.subtotal)}${charge.itbis > 0 ? `, ITBIS ${pesos(charge.itbis)}` : ''}. Total a pagar: ${pesos(charge.total)}.`,
              `Fecha límite de pago: ${charge.dueDate.split('-').reverse().join('/')}.`,
              ...(paymentInstructions ? [`Cómo pagar: ${paymentInstructions}`] : []),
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
   * Creates `organization`'s charge for the month `period` (`YYYY-MM`), which must have ended.
   * Answers why no charge was made when none was: it already had one, it owes nothing, or it is
   * not one BillingSoft charges.
   */
  async function generate(
    organization: OrganizationDocument,
    period: string,
    options: GenerateOptions,
  ): Promise<GenerateResult> {
    if (period >= dominicanPeriod(now())) {
      const message = 'El mes no ha terminado: solo se cobra un mes ya cerrado.';
      throw new AppError(409, 'CONFLICT', message, { period: message });
    }
    const issuerId = options.issuerId ?? null;
    const skip = (reason: 'nothing_to_charge' | 'not_chargeable'): GenerateResult => ({
      document: null,
      created: false,
      reason,
    });
    if (
      notChargedReason(organization, issuerId) ||
      (options.respectPause && organization.billing?.paused)
    ) {
      return skip('not_chargeable');
    }
    if (dominicanPeriod(organization.createdAt) > period) return skip('nothing_to_charge');

    const existing = await BillingCharge.findOne({
      organizationId: organization._id,
      isCurrent: true,
      period,
    });
    if (existing) return { document: existing, created: false, reason: 'exists' };

    const customers = isPartnerPlan(organization.plan)
      ? await Organization.find({ partnerId: organization._id, isActive: true }).sort({
          createdAt: 1,
          _id: 1,
        })
      : [];
    const prices = await currentPrices();
    const used = await transactionsByOrganization(
      [organization._id, ...customers.map((customer) => customer._id)],
      periodBounds(period),
      { reason: 'charge an Organization for a month', actor: options.actor, logger },
    );
    const lines = [
      ...linesOf({ organization, period, prices, used: used.get(String(organization._id)) ?? 0 }),
      ...customers
        .filter((customer) => dominicanPeriod(customer.createdAt) <= period)
        .flatMap((customer) =>
          linesOf({
            organization: customer,
            period,
            prices,
            used: used.get(String(customer._id)) ?? 0,
            customer: {
              id: String(customer._id),
              razonSocial: customer.razonSocial,
              rnc: customer.rnc,
            },
          }),
        ),
    ];
    if (lines.length === 0) return skip('nothing_to_charge');

    const settings = await getBillingSettings();
    const totals = chargeTotals(
      lines.map((line) => line.amount),
      settings.tax,
    );
    if (totals.total <= 0) return skip('nothing_to_charge');

    let document: ChargeDocument;
    try {
      document = await BillingCharge.create({
        organizationId: organization._id,
        number: `COB-${String(await nextSequence('billingCharge')).padStart(6, '0')}`,
        period,
        lines,
        ...totals,
        tax: settings.tax,
        paidAmount: 0,
        balance: totals.total,
        status: 'open',
        dueDate: addDays(dominicanDate(now()), settings.dueDays),
        createdBy: options.actor,
      });
    } catch (err) {
      // Two runs at once: the other saved first.
      const raced =
        (err as { code?: number }).code === 11000 &&
        (await BillingCharge.findOne({
          organizationId: organization._id,
          isCurrent: true,
          period,
        }));
      if (raced) return { document: raced, created: false, reason: 'exists' };
      throw err;
    }
    if (options.notify !== false) await notify(document);
    return { document, created: true };
  }

  return {
    generate,
    notify,
    issuerOrganizationId,

    /**
     * Generates the charge of the month that just ended for every Organization BillingSoft charges
     * that does not have one yet. Idempotent. An Organization it fails for is left for the next run.
     */
    async runMonthly(actor: string, issuerRnc?: string): Promise<RunBillingResponse> {
      const period = previousPeriod(dominicanPeriod(now()));
      const summary = { period, created: 0, existing: 0, skipped: 0, failed: 0 };
      const issuerId = await issuerOrganizationId(issuerRnc);
      const organizations = await Organization.find({
        isActive: true,
        partnerId: null,
        trialEndsAt: null,
        plan: { $ne: 'custom' },
        'billing.paused': { $ne: true },
        ...(issuerId && { _id: { $ne: issuerId } }),
      }).sort({ createdAt: 1, _id: 1 });
      for (const organization of organizations) {
        try {
          const result = await generate(organization, period, {
            actor,
            respectPause: true,
            issuerId,
          });
          if (result.created) summary.created++;
          else if (result.reason === 'exists') summary.existing++;
          else summary.skipped++;
        } catch (err) {
          summary.failed++;
          logger.warn(
            { err, organizationId: String(organization._id), period },
            'Could not charge',
          );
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
      return voided;
    },
  };
}

export type Charges = ReturnType<typeof createCharges>;
