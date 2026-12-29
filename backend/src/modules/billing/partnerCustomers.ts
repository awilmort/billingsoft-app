import type { Types } from 'mongoose';
import { dominicanDate } from '../../lib/dominicanTime';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { Organization } from '../organizations/organization.model';
import { billingOf } from '../subscriptions/billing';
import { cycleAnchorOf } from '../subscriptions/entitlement';
import { PLAN_NAME_ES, prorationOf } from './chargeLines';
import { chargeTotals, dayEs, pesos } from './chargeMath';
import { cycleIndexAt, cycleStartDate } from './cycles';
import { currentPrices } from './planPrices';
import { billingRecipient } from './recipient';
import { getBillingSettings } from './settings';

export interface PartnerCustomersDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
}

/**
 * What it costs a partner when it adds a customer (BILLINGSOFT_ARCHITECTURE.md §4.6): the days
 * left in the partner's cycle, prorated at the partner's price for the customer's plan, which go on
 * the partner's next monthly charge together with the customer's full plan for the cycle that
 * begins then: a partner pays once a month, never in between. During the partner's trial nothing
 * is charged: the customer is in the first charge after the partner starts to pay. The customer
 * has all the transactions of its plan from the day it is added: they are counted in the partner's
 * cycle, which is what the proration pays for. The partner is told either way.
 */
export function createPartnerCustomers({
  logger,
  now,
  emailSender,
  appOrigin,
}: PartnerCustomersDependencies) {
  async function tell(
    partner: OrganizationDocument,
    customer: OrganizationDocument,
    outcome: string[],
  ): Promise<void> {
    const to = await billingRecipient(partner);
    if (!to) return;
    const subject = `Organización agregada: ${customer.razonSocial}`;
    try {
      await emailSender.send(
        brandedEmail(
          to,
          subject,
          {
            preheader: subject,
            heading: subject,
            paragraphs: [
              `Se agregó la organización ${customer.razonSocial} (RNC ${customer.rnc}) con el plan ${PLAN_NAME_ES[customer.plan]}. Ya cuenta con todas las transacciones de su plan.`,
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

  return {
    /**
     * A partner added `customerId`: works out what it owes for the rest of the partner's cycle,
     * leaves it for the next monthly charge, and tells the partner. Never throws: the customer
     * exists whatever goes wrong here.
     */
    async added(customerId: Types.ObjectId): Promise<void> {
      try {
        const customer = await Organization.findById(customerId);
        const partner = customer?.partnerId && (await Organization.findById(customer.partnerId));
        if (!customer || !partner) return;

        if (partner.trialEndsAt) {
          await tell(partner, customer, [
            'Su organización está en periodo de prueba: no se cobra nada por esta organización. Se incluirá, con su plan completo, en el primer cobro después de que empiece a pagar.',
          ]);
          return;
        }

        const anchor = cycleAnchorOf(partner, false);
        // A linked customer that had paid its own term is the partner's from the day it ends.
        const since = new Date(Math.max(now().getTime(), customer.billableSince?.getTime() ?? 0));
        const proration = prorationOf(customer, anchor, since, await currentPrices());
        if (!proration) {
          await tell(partner, customer, ['Esta organización no genera ningún cobro.']);
          return;
        }
        await Organization.updateOne(
          { _id: customer._id },
          { $set: { pendingProration: { ...proration, since } } },
        );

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
        const nextCharge = dayEs(cycleStartDate(anchor, cycleIndexAt(anchor, since) + 1));
        await tell(partner, customer, [
          ...(since > now()
            ? [
                `Ya había pagado su plan hasta el ${dayEs(dominicanDate(since))}: usted lo paga a partir de ese día.`,
              ]
            : []),
          `No se genera un cobro ahora: esta organización se agregará a su cobro mensual del ${nextCharge}.`,
          `En ese cobro pagará ${pesos(totalOf(proration.amount))} por ${
            proration.days === proration.cycleDays
              ? `el ciclo actual completo (${proration.days} días)`
              : `los ${proration.days} días que quedan de su ciclo, prorrateados`
          }, más ${pesos(totalOf(full))} por su plan del ciclo siguiente: ${pesos(totalOf(proration.amount + full))} en total.`,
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
