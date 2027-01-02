'use client';

import { isCustomerAlertSource, type OperationalAlert } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { Badge } from '@/components/ui/badge';
import { platformApi } from '@/lib/api';
import { useMoment } from '@/lib/use-moment';

/** The console refreshes this often: the probes run every minute. */
const REFRESH_MS = 30_000;

function AlertItem({ alert }: { alert: OperationalAlert }) {
  const t = useTranslations('platform.monitoring');
  const moment = useMoment();
  return (
    <li className="flex flex-col gap-1 rounded-xl border bg-card p-4 text-sm">
      <span className="flex flex-wrap items-center gap-2">
        <Badge variant={alert.severity === 'critical' ? 'destructive' : 'warning'}>
          {t(`severities.${alert.severity}`)}
        </Badge>
        <span className="font-medium">{alert.title}</span>
      </span>
      <span>{alert.detail}</span>
      <span className="text-muted-foreground">
        {alert.resolvedAt
          ? t('resolvedOn', { date: moment(alert.resolvedAt, { time: true }) })
          : t('openedOn', { date: moment(alert.openedAt, { time: true }) })}
      </span>
    </li>
  );
}

/** The platform's alerts, services, committed availability and API traffic (plan 12.1). */
export function MonitoringBoard() {
  const t = useTranslations('platform.monitoring');
  const format = useFormatter();
  const monitoring = useQuery({
    queryKey: ['platform', 'monitoring'],
    queryFn: platformApi.monitoring,
    refetchInterval: REFRESH_MS,
  });
  const alerts = monitoring.data?.alerts ?? [];
  const platformAlerts = alerts.filter((alert) => !isCustomerAlertSource(alert.source));
  const customerAlerts = alerts.filter((alert) => isCustomerAlertSource(alert.source));
  const percent = (share: number | null) =>
    share === null
      ? t('none')
      : format.number(share, { style: 'percent', maximumFractionDigits: 2 });

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
      </div>
      {!monitoring.data && (
        <QueryStatus isPending={monitoring.isPending} error={monitoring.error} />
      )}
      {monitoring.data && (
        <>
          <section aria-labelledby="alerts" className="flex flex-col gap-3">
            <h2 id="alerts" className="font-semibold">
              {t('alertsTitle')}
            </h2>
            {platformAlerts.length === 0 && (
              <p className="rounded-xl border bg-card p-6 text-muted-foreground">{t('noAlerts')}</p>
            )}
            <ul className="flex flex-col gap-3">
              {platformAlerts.map((alert) => (
                <AlertItem key={alert.key} alert={alert} />
              ))}
            </ul>
          </section>

          <section aria-labelledby="services" className="flex flex-col gap-3">
            <h2 id="services" className="font-semibold">
              {t('servicesTitle')}
            </h2>
            {monitoring.data.services.length === 0 && (
              <p className="rounded-xl border bg-card p-6 text-muted-foreground">
                {t('noServices')}
              </p>
            )}
            <ul className="grid gap-3 sm:grid-cols-2">
              {monitoring.data.services.map((service) => (
                <li
                  key={service.target}
                  className="flex flex-col gap-1 rounded-xl border bg-card p-4 text-sm"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{t(`targets.${service.target}`)}</span>
                    <Badge variant={service.ok ? 'success' : 'destructive'}>
                      {service.ok ? t('up') : t('down')}
                    </Badge>
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    {t('latency', { ms: service.latencyMs })}
                    {service.failingFor > 0 &&
                      ` · ${t('failingFor', { count: service.failingFor })}`}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="sla" className="flex flex-col gap-3">
            <h2 id="sla" className="font-semibold">
              {t('slaTitle', { month: monitoring.data.sla.month })}
            </h2>
            <dl className="grid gap-x-6 gap-y-3 rounded-xl border bg-card p-6 text-sm sm:grid-cols-[max-content_1fr]">
              <dt className="text-muted-foreground">{t('slaTarget')}</dt>
              <dd>{percent(monitoring.data.sla.targetAvailability)}</dd>
              <dt className="text-muted-foreground">{t('slaDowntime')}</dt>
              <dd>
                {t('slaMinutes', {
                  used: monitoring.data.sla.downtimeMinutes,
                  allowed: monitoring.data.sla.budgetMinutes,
                })}
              </dd>
              <dt className="text-muted-foreground">{t('slaMeasured')}</dt>
              <dd>
                {monitoring.data.sla.availability === null
                  ? t('slaNone')
                  : percent(monitoring.data.sla.availability)}
              </dd>
            </dl>
          </section>

          <section aria-labelledby="traffic" className="flex flex-col gap-3">
            <h2 id="traffic" className="font-semibold">
              {t('trafficTitle', { minutes: monitoring.data.traffic.windowMinutes })}
            </h2>
            <dl className="grid gap-x-6 gap-y-3 rounded-xl border bg-card p-6 text-sm sm:grid-cols-[max-content_1fr]">
              <dt className="text-muted-foreground">{t('requests')}</dt>
              <dd>{monitoring.data.traffic.requests}</dd>
              <dt className="text-muted-foreground">{t('serverErrors')}</dt>
              <dd>{monitoring.data.traffic.serverErrors}</dd>
              <dt className="text-muted-foreground">{t('errorRate')}</dt>
              <dd>{percent(monitoring.data.traffic.errorRate)}</dd>
              <dt className="text-muted-foreground">{t('p95')}</dt>
              <dd>
                {monitoring.data.traffic.p95Ms === null
                  ? t('none')
                  : t('latency', { ms: Math.round(monitoring.data.traffic.p95Ms) })}
              </dd>
            </dl>
          </section>

          <section aria-labelledby="customers" className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <h2 id="customers" className="font-semibold">
                {t('customersTitle', { count: customerAlerts.length })}
              </h2>
              <p className="text-sm text-muted-foreground">{t('customersDescription')}</p>
            </div>
            <ul className="flex flex-col gap-3">
              {customerAlerts.map((alert) => (
                <AlertItem key={alert.key} alert={alert} />
              ))}
            </ul>
          </section>

          <section aria-labelledby="resolved" className="flex flex-col gap-3">
            <h2 id="resolved" className="font-semibold">
              {t('resolvedTitle')}
            </h2>
            {monitoring.data.resolved.length === 0 && (
              <p className="text-sm text-muted-foreground">{t('noResolved')}</p>
            )}
            <ul className="flex flex-col gap-3">
              {monitoring.data.resolved.map((alert) => (
                <AlertItem key={`${alert.key}-${alert.resolvedAt}`} alert={alert} />
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
