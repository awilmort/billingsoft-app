import type { Types } from 'mongoose';
import type { Env } from '../config/env';
import type { EmailSender } from '../lib/email';
import type { Logger } from '../lib/logger';
import { createSecretBox } from '../lib/secretBox';
import { createWebhooks } from '../modules/webhooks/webhooks.service';
import { createContingencies } from '../modules/contingency/contingency.service';
import { createCertificateCustody } from '../modules/certificates/certificateCustody';
import {
  AUTOMATION_JOB_INTERVAL_MS,
  createCertificationAutomation,
} from '../modules/certification/certificationAutomation';
import { createCertification } from '../modules/certification/certification.service';
import { createPortalClient } from '../modules/certification/portalClient';
import { createSimulation } from '../modules/certification/simulation';
import { createExpiryWarnings } from '../modules/certificates/expiryWarnings';
import type { DataKeyProvider } from '../modules/certificates/dataKeys';
import type { DgiiEnvironment } from '@billingsoft/shared';
import { createDgiiClients } from '../modules/dgii/clients';
import { createInvoicing } from '../modules/documents/invoicing.service';
import { createIssuing } from '../modules/documents/issuing.service';
import { createEcfSigning } from '../modules/ecf/ecfSigning';
import { createCharges } from '../modules/billing/charges.service';
import { createIssuerResolver } from '../modules/billing/issuer';
import { createLocks } from '../modules/billing/locks';
import { createPayments } from '../modules/billing/payments.service';
import { createPriceChanges } from '../modules/billing/priceChanges.service';
import { createCollections } from '../modules/collections/collections.service';
import type { CollectionProvider } from '../modules/collections/provider';
import { createSequenceNotices } from '../modules/sequences/sequenceNotices';
import { createSequences } from '../modules/sequences/sequences.service';
import {
  createDirectory,
  DIRECTORY_REFRESH_INTERVAL_MS,
  type Directory,
} from '../modules/directory/directory.service';
import { Organization } from '../modules/organizations/organization.model';
import type { Monitoring } from '../modules/monitoring/monitoring.service';
import { PROBE_INTERVAL_MS } from '../modules/monitoring/probes';
import { createApprovals } from '../modules/receiving/approvals.service';
import { createPeerClient } from '../modules/receiving/peerClient';
import type { DocumentEventPublisher } from '../modules/documents/documentEvents';
import { createTransmission } from '../modules/transmission/transmission.service';
import { runWithTenant } from '../tenancy/tenantContext';
import { runPeriodically, type PeriodicJob } from './periodic';

/** How often the polling job looks for submissions due a poll; each one's own schedule decides. */
export const POLLING_INTERVAL_MS = 5_000;
/** How often the delivery job looks for commercial approvals due an attempt. */
export const APPROVAL_DELIVERY_INTERVAL_MS = 30_000;
/** How often the contingency job tries to send what was issued while DGII was unreachable. */
export const CONTINGENCY_RETRY_INTERVAL_MS = 60_000;
/**
 * How often the billing job looks for plans whose cycle has started without a charge. Idempotent,
 * so a missed hour (or a server that was down the day a cycle started) catches up by itself.
 */
export const BILLING_CYCLES_INTERVAL_MS = 60 * 60_000;
/** How often the job looks for e-CF of payments to email, and for ones DGII rejected. */
export const BILLING_RECEIPTS_INTERVAL_MS = 60_000;
/** How often HandyPay's waiting and failed events are applied again. */
export const COLLECTIONS_SWEEP_INTERVAL_MS = 60_000;
/** How often cards past due are looked at for a reminder. */
export const COLLECTIONS_DUNNING_INTERVAL_MS = 60 * 60_000;
export const COLLECTIONS_RENEWALS_INTERVAL_MS = 60 * 60_000;
/** How often HandyPay is asked whether the renewals that are due were charged. */
export const COLLECTIONS_CONFIRM_INTERVAL_MS = 60 * 60_000;
/** How often HandyPay's account and webhook are checked. */
export const COLLECTIONS_HEALTH_INTERVAL_MS = 24 * 60 * 60_000;
/** How often a scheduled price change is looked at for its reminder and its day. */
export const PRICE_CHANGES_INTERVAL_MS = 60 * 60_000;
/** How often the job looks for certificates due an expiry warning e-mail. */
export const EXPIRY_WARNING_INTERVAL_MS = 6 * 60 * 60_000;
/** How often the job looks for e-NCF ranges running out or expiring, to tell their Organizations. */
export const SEQUENCE_NOTICE_INTERVAL_MS = 60 * 60_000;

export type BackgroundJobsConfig = Pick<
  Env,
  'DGII_ENVIRONMENT' | 'DGII_DIRECTORY_RNC' | 'TOTP_ENCRYPTION_KEY'
>;

/** How often the webhook job looks for events due a delivery attempt. */
export const WEBHOOK_DELIVERY_INTERVAL_MS = 15_000;

/** How often the monitoring job looks across the Organizations for ranges, certificates, webhooks. */
export const FLEET_CHECK_INTERVAL_MS = 15 * 60_000;

export interface BackgroundJobsDependencies {
  /** Operations monitoring (plan 12.1); none outside production, where nothing is worth alerting. */
  monitoring?: Pick<Monitoring, 'runProbes' | 'runFleetChecks'>;
  /** Present when monthly billing runs by itself here (`billingAutorun`): where the app lives. */
  billing?: { appOrigin: string };
  /** Present when card collection through HandyPay is on (`HANDYPAY_ENABLED`). */
  handypay?: { provider: CollectionProvider; apiKeyMode: 'test' | 'live'; appOrigin: string };
  emailSender: EmailSender;
  dataKeys: DataKeyProvider;
  /** Tells the dashboards open on an Organization of the verdicts the polling job receives. */
  documentEvents?: DocumentEventPublisher;
  now: () => Date;
  /** Injected in tests; the global `fetch` otherwise. */
  fetch?: typeof fetch;
}

/**
 * Refreshes the directory cache with the DGII session of the Organization `rnc` (BillingSoft's
 * own): DGII answers the directory only to an authenticated taxpayer, and the cache serves all.
 */
async function refreshDirectory(
  directory: Directory,
  rnc: string,
  environment: DgiiEnvironment,
  logger: Logger,
) {
  const organization = await Organization.findOne({ rnc, isActive: true }).select('_id');
  if (!organization) {
    logger.warn(
      { rnc },
      'DGII_DIRECTORY_RNC names no active Organization; directory not refreshed',
    );
    return;
  }
  await runWithTenant(organization._id, () => directory.refresh(environment));
}

/**
 * The API's background jobs: polling DGII for submission verdicts (implementation plan 3.2),
 * delivering commercial approvals (7.2), refreshing the DGII directory cache (3.3) and running the
 * automated e-CF issuer certifications. Returns a function that stops them.
 */
export function startBackgroundJobs(
  config: BackgroundJobsConfig,
  logger: Logger,
  {
    monitoring,
    billing,
    handypay,
    emailSender,
    dataKeys,
    documentEvents,
    now,
    fetch,
  }: BackgroundJobsDependencies,
): () => Promise<void> {
  const custody = createCertificateCustody({ dataKeys, logger, now });
  const clients = createDgiiClients({ custody, now, fetch });
  const secrets = createSecretBox(config.TOTP_ENCRYPTION_KEY);
  const webhooks = createWebhooks({
    secrets,
    logger,
    now,
  });
  const transmission = createTransmission({
    clients,
    logger,
    now,
    events: webhooks,
    documentEvents,
  });
  const expiryWarnings = createExpiryWarnings({ emailSender, events: webhooks, logger, now });
  const contingencies = createContingencies({ transmission, logger, now, events: webhooks });
  const directory = createDirectory({ clients, logger, now });
  const approvals = createApprovals({
    custody,
    clients,
    directory,
    peers: createPeerClient({ fetch }),
    logger,
    now,
  });

  // The automated certification sends the test sets with the wizard's own engine.
  const sequences = createSequences({ logger, now, events: webhooks });
  const sequenceNotices = createSequenceNotices({
    sequences,
    emailSender,
    events: webhooks,
    logger,
    now,
  });
  const ecfSigning = createEcfSigning({ custody, now });
  const issuing = createIssuing({ sequences, ecfSigning, logger, now });
  const invoicing = createInvoicing({ issuing, contingencies, transmission, logger, now });
  const certification = createCertification({
    ecfSigning,
    custody,
    clients,
    sequences,
    simulation: createSimulation({ invoicing, transmission }),
    logger,
    now,
  });
  const certificationAutomation = createCertificationAutomation({
    portal: createPortalClient({ fetch }),
    sets: certification,
    secrets,
    custody,
    events: webhooks,
    logger,
    now,
  });

  const jobs: PeriodicJob[] = [
    runPeriodically(
      { name: 'dgii-polling', intervalMs: POLLING_INTERVAL_MS, logger },
      transmission.pollDue,
    ),
    runPeriodically(
      { name: 'approval-delivery', intervalMs: APPROVAL_DELIVERY_INTERVAL_MS, logger },
      approvals.deliverDue,
    ),
    runPeriodically(
      { name: 'contingency-retry', intervalMs: CONTINGENCY_RETRY_INTERVAL_MS, logger },
      () => contingencies.retryDue(),
    ),
    runPeriodically(
      { name: 'webhook-delivery', intervalMs: WEBHOOK_DELIVERY_INTERVAL_MS, logger },
      () => webhooks.deliverDue(),
    ),
    runPeriodically(
      { name: 'certification-automation', intervalMs: AUTOMATION_JOB_INTERVAL_MS, logger },
      () => certificationAutomation.runDue(),
    ),
    runPeriodically(
      { name: 'certificate-expiry', intervalMs: EXPIRY_WARNING_INTERVAL_MS, logger },
      () => expiryWarnings.sendDue(),
    ),
    runPeriodically(
      { name: 'sequence-notices', intervalMs: SEQUENCE_NOTICE_INTERVAL_MS, logger },
      () => sequenceNotices.sendDue(),
    ),
  ];

  const directoryRnc = config.DGII_DIRECTORY_RNC;
  if (directoryRnc) {
    jobs.push(
      runPeriodically(
        { name: 'dgii-directory', intervalMs: DIRECTORY_REFRESH_INTERVAL_MS, logger },
        () => refreshDirectory(directory, directoryRnc, config.DGII_ENVIRONMENT, logger),
      ),
    );
  } else {
    logger.warn('DGII_DIRECTORY_RNC is not set: the DGII directory cache is not refreshed');
  }

  const billingOrigin = billing?.appOrigin ?? handypay?.appOrigin;
  const issuer = createIssuerResolver({ rnc: directoryRnc, logger, now });
  const payments = billingOrigin
    ? createPayments({
        logger,
        now,
        emailSender,
        appOrigin: billingOrigin,
        issuer,
        invoicing,
        events: webhooks,
      })
    : undefined;

  if (billing && payments) {
    const charges = createCharges({ logger, now, emailSender, appOrigin: billing.appOrigin });
    const locks = createLocks({ logger, now, emailSender, appOrigin: billing.appOrigin });
    jobs.push(
      runPeriodically(
        { name: 'billing-cycles', intervalMs: BILLING_CYCLES_INTERVAL_MS, logger },
        async () => {
          const summary = await charges.run('system:billing', directoryRnc);
          if (summary.created > 0 || summary.failed > 0) logger.info(summary, 'Billing cycles');
          // What is unpaid past its due date and the days of grace locks its Organization.
          const { locked } = await locks.sweep();
          if (locked > 0) logger.info({ locked }, 'Organizations locked for an unpaid transfer');
        },
      ),
      runPeriodically(
        { name: 'billing-receipts', intervalMs: BILLING_RECEIPTS_INTERVAL_MS, logger },
        () => payments.sendDueReceipts(),
      ),
    );
  } else {
    logger.info(
      'Billing cycles do not run by themselves here (production, or BILLING_AUTORUN=true)',
    );
  }

  let stopRenewal: ((organizationId: Types.ObjectId, by: string) => Promise<void>) | undefined;
  if (handypay && payments) {
    const collections = createCollections({
      logger,
      now,
      emailSender,
      appOrigin: handypay.appOrigin,
      provider: handypay.provider,
      apiKeyMode: handypay.apiKeyMode,
      payments,
      issuer,
    });
    stopRenewal = (organizationId, by) => collections.cancel(organizationId, by);
    jobs.push(
      runPeriodically(
        { name: 'collections-sweep', intervalMs: COLLECTIONS_SWEEP_INTERVAL_MS, logger },
        () => collections.sweep(),
      ),
      runPeriodically(
        { name: 'collections-dunning', intervalMs: COLLECTIONS_DUNNING_INTERVAL_MS, logger },
        () => collections.dunning(),
      ),
      runPeriodically(
        { name: 'collections-renewals', intervalMs: COLLECTIONS_RENEWALS_INTERVAL_MS, logger },
        () => collections.renewals(),
      ),
      runPeriodically(
        {
          name: 'collections-confirm-renewals',
          intervalMs: COLLECTIONS_CONFIRM_INTERVAL_MS,
          logger,
        },
        () => collections.confirmRenewals(),
      ),
      runPeriodically(
        { name: 'collections-health', intervalMs: COLLECTIONS_HEALTH_INTERVAL_MS, logger },
        () => collections.healthCheck(),
      ),
    );
  }

  if (billingOrigin) {
    const priceChanges = createPriceChanges({
      logger,
      now,
      emailSender,
      appOrigin: billingOrigin,
      ...(stopRenewal && { stopRenewal }),
    });
    jobs.push(
      runPeriodically(
        { name: 'price-changes', intervalMs: PRICE_CHANGES_INTERVAL_MS, logger },
        () => priceChanges.run(),
      ),
    );
  }

  if (monitoring) {
    jobs.push(
      runPeriodically({ name: 'monitoring-probes', intervalMs: PROBE_INTERVAL_MS, logger }, () =>
        monitoring.runProbes(),
      ),
      runPeriodically(
        { name: 'monitoring-fleet', intervalMs: FLEET_CHECK_INTERVAL_MS, logger },
        () => monitoring.runFleetChecks(),
      ),
    );
  } else {
    logger.info('Monitoring is off: it runs in production only');
  }

  return async () => {
    await Promise.all(jobs.map((job) => job.stop()));
  };
}
