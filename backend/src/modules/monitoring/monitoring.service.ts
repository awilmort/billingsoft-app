import {
  CUSTOMER_ALERT_SOURCES,
  type AlertSource,
  type MonitoringResponse,
  type OperationalAlert,
} from '@billingsoft/shared';
import type { EmailSender } from '../../lib/email';
import type { Logger } from '../../lib/logger';
import { createAlerts, type Alert } from './alerts';
import { createFleetChecks } from './fleetChecks';
import { OperationalAlertRecord, type OperationalAlertAttributes } from './monitoring.model';
import { createProbes, type ProbeOrigins } from './probes';
import type { RequestMetrics } from './requestMetrics';

/** How long a resolved alert stays on the console's list. */
const RECENTLY_RESOLVED_MS = 7 * 24 * 60 * 60 * 1000;

const toAlert = (alert: OperationalAlertAttributes): OperationalAlert => ({
  key: alert.key,
  source: alert.source,
  severity: alert.severity,
  title: alert.title,
  detail: alert.detail,
  status: alert.status,
  openedAt: alert.openedAt.toISOString(),
  resolvedAt: alert.resolvedAt?.toISOString(),
});

export interface MonitoringDependencies {
  origins: ProbeOrigins;
  metrics: RequestMetrics;
  emailSender: EmailSender;
  /** BillingSoft's operators' inbox. */
  alertRecipient: string;
  logger: Logger;
  now: () => Date;
  fetch?: typeof fetch;
}

/**
 * Operations monitoring and alerting (implementation plan 12.1; MONITORING.md): checks the
 * platform and tells BillingSoft's operators by e-mail when something needs them, and shows the
 * state in the admin console.
 */
export function createMonitoring({
  origins,
  metrics,
  emailSender,
  alertRecipient,
  logger,
  now,
  fetch,
}: MonitoringDependencies) {
  const alerts = createAlerts({ emailSender, recipient: alertRecipient, logger, now });
  const probes = createProbes({ origins, now, fetch });
  const fleet = createFleetChecks({ logger, now });

  return {
    /** The frequent job: probes everything, then judges the outages, the month and the traffic. */
    async runProbes(): Promise<void> {
      await probes.probeAll();
      const outages = await probes.outageAlerts();
      await alerts.reconcile('dgii', outages.dgii);
      await alerts.reconcile('surfaces', outages.surfaces);
      await alerts.reconcile('sla', await probes.slaAlerts());
      await alerts.reconcile('api', metrics.alerts());
    },

    /**
     * The slow job: looks across the Organizations. A check that fails to run leaves its alerts as
     * they are (they must not read as resolved) and does not stop the others.
     */
    async runFleetChecks(): Promise<void> {
      const checks: [AlertSource, () => Promise<Alert[]>][] = [
        ['sequences', () => fleet.sequenceAlerts()],
        ['certificates', () => fleet.certificateAlerts()],
        ['webhooks', () => fleet.webhookAlerts()],
      ];
      for (const [source, check] of checks) {
        try {
          await alerts.reconcile(source, await check());
        } catch (err) {
          logger.error({ err, source }, 'Monitoring check failed');
        }
      }
    },

    /** Everything the console shows. */
    async snapshot(): Promise<MonitoringResponse> {
      const since = new Date(now().getTime() - RECENTLY_RESOLVED_MS);
      const [open, resolved, services, sla] = await Promise.all([
        OperationalAlertRecord.find({ status: 'open' }),
        // The platform's own: every customer that renews a range would push them off the list.
        OperationalAlertRecord.find({
          status: 'resolved',
          resolvedAt: { $gte: since },
          source: { $nin: CUSTOMER_ALERT_SOURCES },
        })
          .sort({ resolvedAt: -1 })
          .limit(50),
        probes.services(),
        probes.sla(),
      ]);
      return {
        // Critical before warning, then oldest first: the longest-standing problem on top.
        alerts: open
          .map(toAlert)
          .sort(
            (a, b) =>
              Number(b.severity === 'critical') - Number(a.severity === 'critical') ||
              a.openedAt.localeCompare(b.openedAt),
          ),
        resolved: resolved.map(toAlert),
        services,
        sla,
        traffic: metrics.summary(),
      };
    },
  };
}

export type Monitoring = ReturnType<typeof createMonitoring>;
