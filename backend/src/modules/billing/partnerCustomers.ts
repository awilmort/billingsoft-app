import { PRORATION_MIN_DAYS } from '@billingsoft/shared';
import type { Types } from 'mongoose';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { Organization } from '../organizations/organization.model';
import { billingOf } from '../subscriptions/billing';
import { cycleAnchorOf } from '../subscriptions/entitlement';
import { chargedAtOnce, PLAN_NAME_ES, prorationOf } from './chargeLines';
import { chargeTotals, dayEs, pesos } from './chargeMath';
import type { Charges, ChargeDocument } from './charges.service';
import { cycleIndexAt, cycleStartDate } from './cycles';
import { currentPrices } from './planPrices';
import { billingRecipient } from './recipient';
import { getBillingSettings } from './settings';

export interface PartnerCustomersDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
  charges: Pick<Charges, 'chargeProration'>;
}

/**
 * What it costs a partner when it adds a customer (BILLINGSOFT_ARCHITECTURE.md §4.6): the days
 * left in the partner's cycle, prorated at the partner's price for the customer's plan. With
 * `PRORATION_MIN_DAYS` or more left it is charged at once, in a charge of its own; with fewer it is
 * put on the partner's next monthly charge, which also carries the customer's full plan. During
 * the partner's trial nothing is charged: the customer is in the first charge after the partner
 * starts to pay. The customer has all the transactions of its plan from the day it is added: they
 * are counted in the partner's cycle, which is what the proration pays for. The partner is told
 * either way.
 */
export function createPartnerCustomers({
  logger,
  now,
  emailSender,
  appOrigin,
  charges,
}: PartnerCustomersDependencies) {
  async function tell(
    partner: OrganizationDocument,
    customer: OrganizationDocument,
    outcome: string[],
  ): Promise<void> {
    const to = await billingRecipient(partner);
    if (!to) return;
    const subject = `Cliente agregado: ${customer.razonSocial}`;
    try {
      await emailSender.send(
        brandedEmail(
          to,
          subject,
          {
            preheader: subject,
            heading: subject,
            paragraphs: [
              `Se agregó el cliente ${customer.razonSocial} (RNC ${customer.rnc}) con el plan ${PLAN_NAME_ES[customer.plan]}. Ya cuenta con todas las transacciones de su plan.`,
              ...outcome,
            ],
          },
          appOrigin,
        ),
      );
    } catch (err) {
      logger.warn({ err, partner: String(partner._id) }, 'Could not tell a partner of a customer');
    }
  }

  /** What the partner is told about the charge for a customer that has been charged at once. */
  const chargedNow = (charge: ChargeDocument, days: number) => [
    `Quedan ${days} días en su ciclo de facturación, así que generamos un cobro por esos días, prorrateados: ${pesos(charge.total)} (${charge.number}), con vencimiento el ${dayEs(charge.dueDate)}.`,
    'El plan completo de este cliente se incluirá en su próximo cobro mensual.',
  ];

  return {
    /**
     * A partner added `customerId`: works out what it owes for the rest of the partner's cycle,
     * charges it or leaves it for the next monthly charge, and tells the partner. Never throws: the
     * customer exists whatever goes wrong here, and what was left pending goes on the next charge.
     */
    async added(customerId: Types.ObjectId, actor: string): Promise<void> {
      try {
        const customer = await Organization.findById(customerId);
        const partner = customer?.partnerId && (await Organization.findById(customer.partnerId));
        if (!customer || !partner) return;

        if (partner.trialEndsAt) {
          await tell(partner, customer, [
            'Su organización está en periodo de prueba: no se cobra nada por este cliente. Se incluirá, con su plan completo, en el primer cobro después de que empiece a pagar.',
          ]);
          return;
        }

        const anchor = cycleAnchorOf(partner, false);
        const proration = prorationOf(customer, anchor, now(), await currentPrices());
        if (!proration) {
          await tell(partner, customer, ['Este cliente no genera ningún cobro.']);
          return;
        }
        const withProration = await Organization.findByIdAndUpdate(
          customer._id,
          { $set: { pendingProration: { ...proration, since: now() } } },
          { returnDocument: 'after' },
        );
        const charge =
          chargedAtOnce(proration) && withProration
            ? await charges.chargeProration(partner, withProration, { actor })
            : null;
        if (charge) {
          await tell(partner, customer, chargedNow(charge, proration.days));
          return;
        }

        const { tax } = await getBillingSettings();
        const totalOf = (amount: number) => chargeTotals([amount], tax).total;
        const full = billingOf(
          {
            plan: customer.plan,
            billingInterval: 'monthly',
            discount: customer.discount,
            partnerId: customer.partnerId,
            contract: customer.contract,
          },
          0,
          await currentPrices(),
        ).charge!.total;
        const nextCharge = dayEs(cycleStartDate(anchor, cycleIndexAt(anchor, now()) + 1));
        await tell(partner, customer, [
          `Quedan ${proration.days} días en su ciclo de facturación (menos de ${PRORATION_MIN_DAYS}), así que no se genera un cobro ahora: se agregará a su próximo cobro mensual, el ${nextCharge}.`,
          `Por este cliente pagará en ese cobro ${pesos(totalOf(proration.amount))} por los ${proration.days} días prorrateados, más ${pesos(totalOf(full))} por su plan del ciclo siguiente: ${pesos(totalOf(proration.amount + full))} en total.`,
        ]);
      } catch (err) {
        logger.error(
          { err, customer: String(customerId) },
          'Could not bill a new partner customer',
        );
      }
    },
  };
}

export type PartnerCustomers = ReturnType<typeof createPartnerCustomers>;
