import { TRIAL_MAX_DOCUMENTS, termsOf, type DgiiEnvironment } from '@billingsoft/shared';
import type { EmailSender } from '../../lib/email';
import { brandedEmail } from '../../lib/emailLayout';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { EcfDocument } from '../documents/ecfDocument.model';
import { billingRecipient } from '../billing/recipient';
import { quotaWindow } from '../billing/usageMonths';
import type { IssuerResolver } from '../billing/issuer';
import { Organization } from '../organizations/organization.model';
import { currentPrices } from '../billing/planPrices';
import {
  COUNTED_ENVIRONMENTS,
  isFreePlan,
  transactionsFilter,
  trialDocumentsFilter,
} from './billing';
import {
  accessOf,
  cycleAnchorOf,
  isPrepaid,
  lockReasonOf,
  usageShare,
  warningLevelOf,
} from './entitlement';
import { createPartnerTrial } from './partnerTrial';

export interface EntitlementsDependencies {
  logger: Logger;
  now: () => Date;
  emailSender: EmailSender;
  appOrigin: string;
  issuer: Pick<IssuerResolver, 'organizationId'>;
  /** False (the default) leaves everything issuing as before: no Organization is ever blocked. */
  enforced?: boolean;
}

/** What issuing a transaction holds until it is stored: undone if it fails, reported if it works. */
export interface Claim {
  /** It is issued to production on the free trial: the document is marked, and uses no plan's transactions. */
  trial: boolean;
  /** The issue failed: a bought transaction taken for it is given back. */
  release(): Promise<void>;
  /** The issue worked: warns the Organization if it is nearing the end of its transactions. */
  issued(): Promise<void>;
}

const NOTHING: Claim = { trial: false, release: async () => {}, issued: async () => {} };

const MESSAGES = {
  trial_ended: 'Su prueba gratuita terminó. Suscríbase para seguir emitiendo comprobantes.',
  payment_required:
    'Su suscripción no está al día. Pague para seguir emitiendo comprobantes: sus documentos y sus datos siguen disponibles.',
  canceled:
    'Canceló su suscripción y el período que pagó terminó. Suscríbase de nuevo para seguir emitiendo comprobantes: sus documentos, sus datos y las transacciones que compró siguen disponibles.',
  overdue:
    'Su cuenta está bloqueada porque no hemos confirmado el pago de un cobro por transferencia (la suya, o la de su proveedor). Envíenos el comprobante o escríbanos para desbloquearla: sus documentos y sus datos siguen disponibles.',
  operator:
    'Su cuenta (o la de su proveedor) fue bloqueada por BillingSoft. Escríbanos para resolverlo: sus documentos y sus datos siguen disponibles.',
  trialQuota: `Alcanzó los ${TRIAL_MAX_DOCUMENTS} documentos que incluye la prueba gratuita en producción. Suscríbase a un plan para seguir emitiendo.`,
  quota:
    'Usó todas las transacciones de su plan de este mes. Compre más transacciones para seguir emitiendo: no vencen y se usan solo cuando su plan se agota. Las del plan se reinician el día 1.',
};

/**
 * What a prepaid Organization (`entitlement.ts`) is allowed to issue: nothing without a trial or a
 * term it paid for, and, once its plan's transactions of the period are used, only what it bought.
 * Every e-CF is issued through one place (`issuing.service`), which asks here first.
 *
 * Only documents issued to DGII's production environment use up transactions (the test and
 * certification environments are free), but an Organization with nothing paid cannot issue to
 * either: it has to subscribe to keep working. A transaction past the plan's takes one from the
 * Organization's packs, atomically, so two documents issued at once never spend the same one; the
 * count of the period is read first, so two issued at the very edge may both pass by one.
 */
export function createEntitlements({
  logger,
  now,
  emailSender,
  appOrigin,
  issuer,
  enforced = false,
}: EntitlementsDependencies) {
  const partnerTrial = createPartnerTrial({ logger, now });

  async function warn(organizationId: string, level: number, windowStart: Date): Promise<void> {
    const claimed = await Organization.findOneAndUpdate(
      {
        _id: organizationId,
        $or: [
          { quotaNotice: { $exists: false } },
          { 'quotaNotice.windowStart': { $ne: windowStart } },
          { 'quotaNotice.level': { $lt: level } },
        ],
      },
      { $set: { quotaNotice: { windowStart, level } } },
    );
    if (!claimed) return;
    const to = await billingRecipient(claimed);
    if (!to) return;
    const exhausted = level >= 100;
    const subject = exhausted
      ? 'Se agotaron sus transacciones de BillingSoft'
      : `Ha usado el ${level}% de sus transacciones de BillingSoft`;
    await emailSender.send(
      brandedEmail(
        to,
        subject,
        {
          preheader: exhausted
            ? 'Compre más para seguir emitiendo comprobantes.'
            : 'Compre más transacciones antes de quedarse sin ellas.',
          heading: subject,
          paragraphs: exhausted
            ? [
                `${claimed.razonSocial} usó todas las transacciones disponibles. Para seguir emitiendo comprobantes necesita comprar más.`,
                'Las transacciones que compra no vencen: se usan solo cuando las de su plan se agotan.',
              ]
            : [
                `${claimed.razonSocial} lleva el ${level}% de las transacciones disponibles este mes.`,
                'Puede comprar más cuando quiera: no vencen, y se usan solo cuando las de su plan se agotan. Si se acaban, no podrá emitir hasta comprar más.',
              ],
          action: { label: 'Comprar transacciones', url: `${appOrigin}/suscripcion` },
        },
        appOrigin,
      ),
    );
  }

  return {
    enforced,

    /**
     * Whether the current Organization may issue a document to `environment`, taking the
     * transaction it needs. Throws `PAYMENT_REQUIRED` or `QUOTA_EXCEEDED` (HTTP 402) when it may not.
     */
    async claim(environment: DgiiEnvironment): Promise<Claim> {
      if (!enforced) return NOTHING;
      const id = currentOrganizationId('Issuing a document');
      const organization = await Organization.findById(id);
      if (!organization) return NOTHING;
      // A lock is the same whoever pays and however: nothing is issued until it is lifted.
      const partner = organization.partnerId
        ? await Organization.findById(organization.partnerId).select('lock')
        : null;
      const locked = lockReasonOf(organization, partner);
      if (locked) throw new AppError(402, 'PAYMENT_REQUIRED', MESSAGES[locked]);
      if (!isPrepaid(organization, await issuer.organizationId())) {
        // A partner and its customers are not charged by card, but a partner's trial limits them.
        const trial = await partnerTrial.check(organization, environment);
        return trial ? { ...NOTHING, trial } : NOTHING;
      }

      const instant = now();
      let access = accessOf(organization, instant);
      // A plan that costs nothing owes no payment. The price list is read only for an Organization
      // that would be locked for one, not on every document issued.
      if (access.status === 'locked' && isFreePlan(organization, await currentPrices())) {
        access = accessOf(organization, instant, true);
      }
      if (access.status === 'locked') {
        throw new AppError(
          402,
          'PAYMENT_REQUIRED',
          MESSAGES[access.lockedReason ?? 'payment_required'],
        );
      }
      if (!COUNTED_ENVIRONMENTS.includes(environment)) return NOTHING;

      const terms = termsOf(organization.plan);
      if (!terms) return NOTHING;
      const window = quotaWindow(cycleAnchorOf(organization, true), instant);

      // The trial issues a few documents to production, whatever the plan includes; there is no
      // buying more before subscribing. Those are marked, and counted apart from a plan's.
      const trial = access.status === 'trial';
      const used = await EcfDocument.countDocuments(
        trial ? trialDocumentsFilter() : transactionsFilter(window),
      );
      const included = trial
        ? Math.min(terms.transactions, TRIAL_MAX_DOCUMENTS)
        : terms.transactions;
      if (trial && used >= included) throw new AppError(402, 'QUOTA_EXCEEDED', MESSAGES.trialQuota);

      let spent = false;
      if (used >= included) {
        const taken = await Organization.findOneAndUpdate(
          { _id: id, packBalance: { $gt: 0 } },
          { $inc: { packBalance: -1 } },
          { returnDocument: 'after' },
        );
        if (!taken) throw new AppError(402, 'QUOTA_EXCEEDED', MESSAGES.quota);
        spent = true;
        organization.packBalance = taken.packBalance;
      }
      const left = organization.packBalance;

      return {
        trial,
        release: async () => {
          if (spent) await Organization.updateOne({ _id: id }, { $inc: { packBalance: 1 } });
        },
        issued: async () => {
          try {
            const level = warningLevelOf(usageShare(used + 1, included, left));
            if (level > 0) await warn(String(id), level, window.start);
          } catch (err) {
            logger.warn({ err, organization: String(id) }, 'Could not send a usage warning');
          }
        },
      };
    },
  };
}

export type Entitlements = ReturnType<typeof createEntitlements>;
