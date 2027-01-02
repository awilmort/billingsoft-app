import {
  INCOME_PAGE_SIZE,
  type IncomePayment,
  type IncomePaymentListResponse,
} from '@billingsoft/shared';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors';
import { parseQuery } from '../../middleware/validate';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { Organization } from '../organizations/organization.model';
import { BillingCharge } from './billingCharge.model';
import { BillingPayment } from './billingPayment.model';
import type { IssuerResolver } from './issuer';
import { paymentLines, type PaymentDocument } from './payments.service';
import { billingRecipient } from './recipient';

const querySchema = z.object({ since: z.iso.datetime().optional() });

const ref = (ecf: { documentId: unknown; encf: string }) => ({
  documentId: String(ecf.documentId),
  encf: ecf.encf,
});

async function toIncome(payment: PaymentDocument): Promise<IncomePayment> {
  const [organization, charge] = await Promise.all([
    Organization.findById(payment.organizationId),
    BillingCharge.findById(payment.chargeId),
  ]);
  const email = await billingRecipient(organization!);
  const { ecf, reversal } = payment;
  return {
    id: String(payment._id),
    updatedAt: payment.updatedAt.toISOString(),
    customer: {
      id: String(organization!._id),
      name: organization!.razonSocial,
      rnc: organization!.rnc,
      ...(email && { email }),
    },
    chargeNumber: charge!.number,
    amount: payment.amount,
    paidAt: payment.paidAt.toISOString(),
    method: payment.method,
    ...(payment.reference && { reference: payment.reference }),
    lines: await paymentLines(payment, charge!),
    ...(ecf && { ecf: ref(ecf) }),
    ...(reversal && {
      reversal: {
        at: reversal.at.toISOString(),
        reason: reversal.reason,
        ...(reversal.creditNote && { creditNote: ref(reversal.creditNote) }),
      },
    }),
  };
}

/**
 * `GET /v1/own/payments`: what BillingSoft's customers paid it, for the books of the company behind
 * it. Only that company's own API key reads it (`DGII_DIRECTORY_RNC`), and only acting for itself:
 * it names every customer. A page starts at the change `since` names, that one included, so nothing
 * that changes while it is being read is missed.
 */
export function incomeHandlers(issuer: Pick<IssuerResolver, 'organizationId'>) {
  const requireOwn: RequestHandler = async (req, _res, next) => {
    const own = await issuer.organizationId();
    if (req.actingFor || !own || own !== String(currentOrganizationId('Reading the income'))) {
      throw new AppError(403, 'FORBIDDEN', 'Only BillingSoft’s own Organization reads its income.');
    }
    next();
  };
  const list: RequestHandler = async (req, res) => {
    const { since } = parseQuery(querySchema, req.query);
    const payments = await BillingPayment.find(
      since ? { updatedAt: { $gte: new Date(since) } } : {},
    )
      .sort({ updatedAt: 1, _id: 1 })
      .limit(INCOME_PAGE_SIZE);
    const body: IncomePaymentListResponse = { payments: await Promise.all(payments.map(toIncome)) };
    res.set('Cache-Control', 'no-store').json(body);
  };
  return { list: [requireOwn, list] };
}
