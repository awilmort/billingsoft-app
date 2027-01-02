import {
  isModifiable,
  isTransferCharge,
  type ApiDocumentRequest,
  type BillingIssuer,
  type IncomePayment,
  type RecordPaymentRequest,
} from '@billingsoft/shared';
import { Types, type HydratedDocument } from 'mongoose';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { runWithTenant } from '../../tenancy/tenantContext';
import { renderDocumentPdf } from '../documents/documentPdf';
import { EcfDocument } from '../documents/ecfDocument.model';
import type { Invoicing } from '../documents/invoicing.service';
import { issuedContent } from '../documents/issuedContent';
import { Organization } from '../organizations/organization.model';
import type { WebhookEmitter } from '../webhooks/webhooks.service';
import { BillingCharge } from './billingCharge.model';
import { takeBackCardCharge } from './cardGrants';
import { BillingPayment, type BillingPaymentAttributes } from './billingPayment.model';
import type { ChargeDocument } from './charges.service';
import {
  CARD_FEE_DESCRIPTION,
  fromCents,
  netForGross,
  periodLabelEs,
  pesos,
  round2,
  toCents,
} from './chargeMath';
import { releaseOverdueLock } from './locks';
import { createOperatorAlert } from './operatorAlert';
import { settleTransfers } from './transferRequest.model';
import type { IssuerResolver } from './issuer';
import { billingRecipient } from './recipient';

export type PaymentDocument = HydratedDocument<BillingPaymentAttributes>;

/** How long a payment is held while its e-CF is issued: longer than issuing takes. */
const ECF_LEASE_MS = 2 * 60_000;

/** An e-CF line's description is at most 80 characters. */
const clip = (text: string, length: number) => text.replace(/\s+/g, ' ').trim().slice(0, length);

/**
 * What a payment pays of its charge: what was received less the card fee it carried, which pays
 * for the processor and no part of the charge.
 */
const appliedOf = (payment: Pick<PaymentDocument, 'amount' | 'cardFee'>): number =>
  fromCents(toCents(payment.amount) - toCents(payment.cardFee?.gross ?? 0));

/** What an operator is told when the e-CF of a payment cannot be issued because of the issuer. */
const ISSUER_PROBLEMS: Record<Exclude<BillingIssuer['state'], 'ready'>, string> = {
  not_configured:
    'BillingSoft aún no sabe desde qué organización emite: falta configurar el RNC de la empresa (DGII_DIRECTORY_RNC).',
  not_found: 'No existe una organización con el RNC de la empresa: no se puede emitir el e-CF.',
  inactive: 'La organización emisora de BillingSoft está desactivada: no se puede emitir el e-CF.',
  not_production:
    'La organización emisora de BillingSoft aún no está en el ambiente de producción de la DGII: no se puede emitir el e-CF.',
  no_certificate:
    'La organización emisora de BillingSoft no tiene un certificado digital vigente: no se puede emitir el e-CF.',
};

/**
 * What `payment` paid for, before ITBIS. A payment that settles the whole charge is itemized like
 * the charge, so it totals the charge; any other is one line for what was received, whose ITBIS is
 * included in it. A card payment adds the fee it carried, as a line of its own.
 */
export async function paymentLines(
  payment: PaymentDocument,
  charge: ChargeDocument,
): Promise<IncomePayment['lines']> {
  const otherLive = await BillingPayment.countDocuments({
    chargeId: charge._id,
    status: 'recorded',
    _id: { $ne: payment._id },
  });
  const applied = appliedOf(payment);
  const { tax } = charge;
  const settlesWhole = otherLive === 0 && toCents(applied) === toCents(charge.total);
  const lines = settlesWhole
    ? charge.lines.map((line) => {
        // A line of several is itemized as such when its amount divides into centavos evenly.
        const quantity = toCents(line.amount) % line.quantity === 0 ? line.quantity : 1;
        return {
          name: clip(line.description, 80),
          quantity,
          unitPrice: round2(line.amount / quantity),
          tax,
        };
      })
    : [
        {
          name: clip(
            `Pago a cuenta ${charge.number} — suscripción BillingSoft ${periodLabelEs(charge.period)}`,
            80,
          ),
          quantity: 1,
          unitPrice: netForGross(applied, tax).net,
          tax,
        },
      ];
  return payment.cardFee
    ? [...lines, { name: CARD_FEE_DESCRIPTION, quantity: 1, unitPrice: payment.cardFee.net, tax }]
    : lines;
}

/** Why the e-CF could not be issued, in words an operator can act on. */
function problemOf(err: unknown): string {
  if (err instanceof AppError) {
    const fields = err.fields ? ` (${Object.values(err.fields).join(' ')})` : '';
    return `${err.message}${fields}`.slice(0, 1000);
  }
  return 'No se pudo emitir el e-CF por un error inesperado. Intente de nuevo.';
}

export interface PaymentsDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
  issuer: IssuerResolver;
  /** BillingSoft's own issuing, the one every Organization's documents go through. */
  invoicing: Pick<Invoicing, 'issueApiDocument' | 'issueNote'>;
  events?: WebhookEmitter;
}

/**
 * Payments received from Organizations, and the e-CF each one issues (BILLINGSOFT_ARCHITECTURE.md
 * §4.6). BillingSoft issues its comprobante for money received, so recording a payment is what
 * issues it: an E31 to the Organization for the amount, through the same pipeline an Organization's
 * own documents use, from BillingSoft's own Organization. The payment is the money and is never
 * lost: if the e-CF cannot be issued (the issuer is not ready, DGII refuses the document) the
 * payment stays recorded with the reason, and the e-CF is issued again from the console.
 *
 * Everything that records a payment goes through `record`: a person in the console, or HandyPay's
 * card collections (`source: 'handypay'`, with the processor's reference).
 */
export function createPayments({
  logger,
  now,
  emailSender,
  appOrigin,
  issuer,
  invoicing,
  events,
}: PaymentsDependencies) {
  /**
   * Tells the books of the company behind BillingSoft that a payment changed: they read it at
   * `GET /v1/own/payments`. Never throws: the payment stands, and the books read again every day.
   */
  async function announce(payment: Pick<PaymentDocument, '_id'>): Promise<void> {
    try {
      const own = await issuer.organizationId();
      if (!own) return;
      await runWithTenant(new Types.ObjectId(own), async () => {
        await events?.emit('own.payment_changed', { paymentId: String(payment._id) });
      });
    } catch (err) {
      logger.error({ err, payment: String(payment._id) }, 'Could not announce a payment');
    }
  }

  /** Brings a charge's paid amount, balance and status in line with its recorded payments. */
  async function recompute(chargeId: Types.ObjectId): Promise<ChargeDocument> {
    const charge = await BillingCharge.findById(chargeId);
    if (!charge) throw new AppError(404, 'NOT_FOUND', 'Cobro no encontrado.');
    if (charge.status === 'void' || charge.status === 'refunded') return charge;
    const payments = await BillingPayment.find({ chargeId, status: 'recorded' }).select(
      'amount cardFee',
    );
    const paid = round2(payments.reduce((sum, payment) => sum + appliedOf(payment), 0));
    const balance = round2(Math.max(0, charge.total - paid));
    const status = balance === 0 ? 'paid' : paid > 0 ? 'partial' : 'open';
    return (await BillingCharge.findByIdAndUpdate(
      chargeId,
      { $set: { paidAmount: paid, balance, status } },
      { returnDocument: 'after' },
    ))!;
  }

  const alertOperators = createOperatorAlert({ emailSender, appOrigin, logger });

  /** The request for an E31 for `payment`, for exactly what was received (`paymentLines`). */
  async function ecfRequest(
    payment: PaymentDocument,
    charge: ChargeDocument,
  ): Promise<ApiDocumentRequest> {
    const organization = await Organization.findById(payment.organizationId);
    if (!organization) throw new AppError(404, 'NOT_FOUND', 'Organización no encontrada.');
    const lines = await paymentLines(payment, charge);
    return {
      type: '31',
      incomeType: '01',
      payment: { type: 'cash' },
      buyer: {
        name: clip(organization.razonSocial, 150),
        rnc: organization.rnc,
        ...(organization.address && { address: organization.address }),
      },
      lines: lines.map((line) => ({
        name: line.name,
        kind: 'service' as const,
        quantity: String(line.quantity),
        unitPrice: line.unitPrice.toFixed(2),
        tax: line.tax,
      })),
    };
  }

  /**
   * Issues the e-CF of a payment that has none, or whose last one DGII rejected. Never throws: what
   * went wrong is kept on the payment (`ecfError`), and told to whoever the settings name. Two
   * requests at once issue one: the payment is held while its e-CF is being issued.
   */
  async function issueEcf(paymentId: Types.ObjectId, by: string): Promise<PaymentDocument> {
    const claimed = await BillingPayment.findOneAndUpdate(
      {
        _id: paymentId,
        status: 'recorded',
        ecf: { $exists: false },
        $or: [{ ecfLeaseUntil: { $exists: false } }, { ecfLeaseUntil: { $lt: now() } }],
      },
      { $set: { ecfLeaseUntil: new Date(now().getTime() + ECF_LEASE_MS) } },
      { returnDocument: 'after' },
    );
    if (!claimed) return (await BillingPayment.findById(paymentId))!;

    try {
      const { issuer: resolved, organization: own } = await issuer.resolve();
      if (!own)
        throw new AppError(
          409,
          'CONFLICT',
          ISSUER_PROBLEMS[resolved.state as keyof typeof ISSUER_PROBLEMS],
        );
      const charge = (await BillingCharge.findById(claimed.chargeId))!;
      const request = await ecfRequest(claimed, charge);

      const { document } = await runWithTenant(own._id, () =>
        invoicing.issueApiDocument(request, by),
      );
      return (await BillingPayment.findByIdAndUpdate(
        paymentId,
        {
          $set: { ecf: { documentId: document._id, encf: document.encf } },
          $unset: { ecfError: 1, ecfLeaseUntil: 1 },
        },
        { returnDocument: 'after' },
      ))!;
    } catch (err) {
      const problem = problemOf(err);
      logger.warn({ err, payment: String(paymentId) }, 'Could not issue the e-CF of a payment');
      const failed = (await BillingPayment.findByIdAndUpdate(
        paymentId,
        { $set: { ecfError: problem }, $unset: { ecfLeaseUntil: 1 } },
        { returnDocument: 'after' },
      ))!;
      await alertOperators('No se pudo emitir un e-CF', [
        `El pago de ${pesos(claimed.amount)} registrado para el cobro de ${String(claimed.chargeId)} quedó sin e-CF.`,
        problem,
        'El pago está registrado. Emita el e-CF de nuevo desde Facturación → Pagos.',
      ]);
      return failed;
    }
  }

  /** The e-CF of a payment, a document of BillingSoft's own Organization. */
  async function ecfDocument(payment: Pick<PaymentDocument, 'ecf'>) {
    if (!payment.ecf) return null;
    const ownerId = await issuer.organizationId();
    if (!ownerId) return null;
    return runWithTenant(new Types.ObjectId(ownerId), () =>
      EcfDocument.findById(payment.ecf!.documentId),
    );
  }

  /** Emails the e-CF (its PDF and XML) to the Organization, once DGII accepted it. */
  async function sendReceipt(paymentId: Types.ObjectId): Promise<boolean> {
    const payment = await BillingPayment.findById(paymentId);
    if (!payment || payment.status !== 'recorded' || !payment.ecf) return false;
    const [document, organization, charge] = await Promise.all([
      ecfDocument(payment),
      Organization.findById(payment.organizationId),
      BillingCharge.findById(payment.chargeId),
    ]);
    if (!document || !organization || !charge) return false;
    if (!['accepted', 'conditionally_accepted'].includes(document.status)) return false;
    const to = await billingRecipient(organization);
    if (!to) return false;
    try {
      await emailSender.send({
        ...brandedEmail(
          to,
          `Su comprobante fiscal ${document.encf}`,
          {
            preheader: `Recibimos su pago de ${pesos(payment.amount)}.`,
            heading: 'Recibimos su pago',
            paragraphs: [
              `Recibimos su pago de ${pesos(payment.amount)} correspondiente al cobro ${charge.number} (${periodLabelEs(charge.period)}). ¡Gracias!`,
              `Adjuntamos su comprobante fiscal electrónico (e-CF) ${document.encf}, en PDF y XML.`,
            ],
          },
          appOrigin,
        ),
        attachments: [
          { filename: `${document.encf}.pdf`, content: await renderDocumentPdf(document) },
          { filename: `${document.encf}.xml`, content: Buffer.from(document.xml, 'utf8') },
        ],
      });
      await BillingPayment.updateOne({ _id: paymentId }, { $set: { emailedAt: now() } });
      return true;
    } catch (err) {
      logger.warn({ err, payment: String(paymentId) }, 'Could not email the e-CF of a payment');
      return false;
    }
  }

  return {
    recompute,
    issueEcf,
    ecfDocument,
    sendReceipt,

    /**
     * Records `amount` received against a charge, as `by`, and issues its e-CF. Refuses a void or
     * paid charge, and more than what is still owed. Never fails because of the e-CF. A card
     * payment names the `cardFee` it carried on top of `amount`: what was received is both, and
     * only `amount` pays the charge.
     */
    async record(
      chargeId: Types.ObjectId,
      input: RecordPaymentRequest,
      by: string,
      source: 'manual' | 'handypay' = 'manual',
      provider?: { name: 'handypay'; paymentRef: string; invoiceRef?: string },
      cardFee?: { net: number; gross: number },
    ): Promise<{ payment: PaymentDocument; charge: ChargeDocument }> {
      const charge = await BillingCharge.findById(chargeId);
      if (!charge) throw new AppError(404, 'NOT_FOUND', 'Cobro no encontrado.');
      if (charge.status === 'void') throw new AppError(409, 'CONFLICT', 'Este cobro está anulado.');
      if (charge.status === 'refunded') {
        throw new AppError(409, 'CONFLICT', 'Este cobro fue reembolsado.');
      }
      if (charge.status === 'paid' || charge.balance <= 0) {
        throw new AppError(409, 'CONFLICT', 'Este cobro ya está pagado.');
      }

      const errors: Record<string, string> = {};
      const paidAt = input.paidAt ? new Date(input.paidAt) : now();
      if (paidAt.getTime() > now().getTime() + 24 * 60 * 60_000) {
        errors.paidAt = 'La fecha no puede ser futura.';
      } else if (paidAt.getUTCFullYear() < 2020) {
        errors.paidAt = 'Fecha inválida.';
      }
      // What the payment pays of the charge: the fee it carried is the processor's.
      if (toCents(input.amount) > toCents(charge.balance)) {
        errors.amount = `Excede el saldo pendiente (${pesos(charge.balance)}).`;
      }
      if (Object.keys(errors).length > 0) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Revise los campos marcados.', errors);
      }

      const created = await BillingPayment.create({
        organizationId: charge.organizationId,
        chargeId: charge._id,
        amount: fromCents(toCents(input.amount) + toCents(cardFee?.gross ?? 0)),
        ...(cardFee && { cardFee }),
        paidAt,
        method: input.method,
        ...(input.reference && { reference: input.reference }),
        ...(input.notes && { notes: input.notes }),
        source,
        ...(provider && { provider }),
        recordedBy: by,
        status: 'recorded',
      });
      // Two payments recorded at the same moment can overshoot the balance: the later one yields,
      // and only it. Each counts the payments up to itself, so the earlier one never sees the other.
      const [upToIt] = await BillingPayment.aggregate<{ total: number }>([
        {
          $match: {
            chargeId: charge._id,
            status: 'recorded',
            _id: { $lte: created._id },
          },
        },
        {
          $group: {
            _id: null,
            total: { $sum: { $subtract: ['$amount', { $ifNull: ['$cardFee.gross', 0] }] } },
          },
        },
      ]);
      if (toCents(upToIt?.total ?? 0) > toCents(charge.total)) {
        await BillingPayment.deleteOne({ _id: created._id });
        await recompute(charge._id);
        throw new AppError(
          409,
          'CONFLICT',
          'El saldo cambió mientras se registraba. Vuelva a cargar e intente de nuevo.',
        );
      }
      const paid = await recompute(charge._id);
      // What was overdue may not be now: an Organization locked for it is let in again.
      if (paid.status === 'paid') {
        await settleTransfers(charge._id, by, now());
        await releaseOverdueLock(charge.organizationId, now());
      }
      const payment = await issueEcf(created._id, by);
      await announce(payment);
      return { payment, charge: (await BillingCharge.findById(charge._id))! };
    },

    /**
     * Issues the e-CF again: of a payment that has none, or whose e-CF DGII rejected (a new e-NCF;
     * the rejected one stays in BillingSoft's own documents).
     */
    async retryEcf(paymentId: Types.ObjectId, by: string): Promise<PaymentDocument> {
      const payment = await BillingPayment.findById(paymentId);
      if (!payment) throw new AppError(404, 'NOT_FOUND', 'Pago no encontrado.');
      if (payment.status !== 'recorded') {
        throw new AppError(409, 'CONFLICT', 'Este pago está revertido.');
      }
      if (payment.ecf) {
        const document = await ecfDocument(payment);
        if (document?.status !== 'rejected') {
          throw new AppError(409, 'CONFLICT', 'Este pago ya tiene un e-CF vigente.');
        }
        await BillingPayment.updateOne(
          { _id: paymentId },
          { $unset: { ecf: 1, emailedAt: 1, ecfAlertedAt: 1 }, $inc: { ecfAttempt: 1 } },
        );
      }
      const issued = await issueEcf(paymentId, by);
      await announce(issued);
      return issued;
    },

    /**
     * Reverses a payment: the charge is payable again, and a credit note (E34) cancels the e-CF
     * that was issued for it. One DGII rejected has no fiscal effect and needs no note; one not yet
     * sent to DGII (or annulled) cannot be reversed until it is, as a note modifies only a document
     * DGII has taken.
     */
    async reverse(paymentId: Types.ObjectId, reason: string, by: string): Promise<PaymentDocument> {
      const payment = await BillingPayment.findById(paymentId);
      if (!payment) throw new AppError(404, 'NOT_FOUND', 'Pago no encontrado.');
      if (payment.status === 'reversed') {
        throw new AppError(409, 'CONFLICT', 'Este pago ya está revertido.');
      }

      let creditNote: { documentId: Types.ObjectId; encf: string } | undefined;
      const document = await ecfDocument(payment);
      if (document && document.status !== 'rejected') {
        if (!isModifiable(document.status)) {
          throw new AppError(
            409,
            'CONFLICT',
            'El e-CF de este pago aún no se ha enviado a la DGII (o está anulado): no se puede revertir todavía.',
          );
        }
        const content = issuedContent(document.xml);
        const { document: note } = await runWithTenant(document.organizationId, () =>
          invoicing.issueNote(
            document,
            {
              type: '34',
              modification: 'void',
              reason: clip(`Reverso del pago: ${reason}`, 90),
              payment: { type: 'cash' },
              ...(content.incomeType && { incomeType: content.incomeType }),
              lines: content.lines,
            },
            by,
          ),
        );
        creditNote = { documentId: note._id, encf: note.encf };
      }

      const reversed = await BillingPayment.findOneAndUpdate(
        { _id: paymentId, status: 'recorded' },
        {
          $set: {
            status: 'reversed',
            reversal: { at: now(), reason, by, ...(creditNote && { creditNote }) },
          },
        },
        { returnDocument: 'after' },
      );
      if (!reversed) throw new AppError(409, 'CONFLICT', 'Este pago cambió: vuelva a cargarlo.');
      const charge = await recompute(reversed.chargeId);
      // A card charge has no use unpaid: what it granted goes back, and it is marked refunded.
      if (!isTransferCharge(charge.kind)) await takeBackCardCharge(charge._id, now);
      await announce(reversed);
      return reversed;
    },

    /**
     * The job's pass: emails the e-CF of every payment whose DGII accepted it and that has not been
     * sent, and tells whoever the settings name of an e-CF DGII rejected. Returns what it sent.
     */
    async sendDueReceipts(): Promise<{ sent: number; rejected: number }> {
      const summary = { sent: 0, rejected: 0 };
      const pending = await BillingPayment.find({
        status: 'recorded',
        ecf: { $exists: true },
        $or: [{ emailedAt: { $exists: false } }, { ecfAlertedAt: { $exists: false } }],
      })
        .sort({ createdAt: 1 })
        .limit(50);
      for (const payment of pending) {
        const document = await ecfDocument(payment);
        if (document?.status === 'rejected' && !payment.ecfAlertedAt) {
          await BillingPayment.updateOne({ _id: payment._id }, { $set: { ecfAlertedAt: now() } });
          await alertOperators('La DGII rechazó un e-CF', [
            `La DGII rechazó el e-CF ${document.encf} emitido por un pago de ${pesos(payment.amount)}.`,
            'Emita el e-CF de nuevo desde Facturación → Pagos.',
          ]);
          summary.rejected++;
        } else if (!payment.emailedAt && (await sendReceipt(payment._id))) {
          summary.sent++;
        }
      }
      return summary;
    },
  };
}

export type Payments = ReturnType<typeof createPayments>;
