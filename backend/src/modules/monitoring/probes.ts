import {
  PROBE_TARGETS,
  SLA_TARGET_AVAILABILITY,
  type DgiiEnvironment,
  type ProbeTarget,
  type ServiceStatus,
  type SlaStatus,
} from '@billingsoft/shared';
import { dominicanDate } from '../../lib/dominicanTime';
import { dgiiUrl } from '../dgii/http';
import type { Alert } from './alerts';
import { ProbeState, ProbeTotals } from './monitoring.model';

/** How often every target is probed. */
export const PROBE_INTERVAL_MS = 60_000;
/** A probe that takes longer has failed. */
const PROBE_TIMEOUT_MS = 10_000;
/** How many probes in a row must fail before it is an outage, not a blip. */
export const OUTAGE_AFTER_FAILURES = 3;
/** The share of the month's downtime budget at which the operators are warned. */
const SLA_WARNING_SHARE = 0.5;

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
/** The Dominican Republic's UTC offset: no daylight saving time. */
const DOMINICAN_OFFSET_MS = -4 * HOUR_MS;

export interface ProbeOrigins {
  APP_ORIGIN: string;
  ADMIN_ORIGIN: string;
  MARKETING_ORIGIN: string;
  DGII_ENVIRONMENT: DgiiEnvironment;
}

interface ProbeSpec {
  target: ProbeTarget;
  url: string;
  /** DGII's service answers the plain semilla request with anything below 500 when it is up. */
  isUp: (status: number) => boolean;
  /** What a lasting failure is called, and how serious it is. */
  alert: Pick<Alert, 'severity' | 'title'> & { detail: string };
}

const isOk = (status: number) => status >= 200 && status < 300;

function specs(origins: ProbeOrigins): ProbeSpec[] {
  return [
    {
      target: 'api',
      url: `${origins.APP_ORIGIN}/api/health`,
      isUp: isOk,
      alert: {
        severity: 'critical',
        title: 'La API no responde',
        detail:
          'El chequeo de salud de la API, pedido por la ruta del navegador (frontend → API → MongoDB), falla. Los clientes no pueden emitir ni consultar comprobantes.',
      },
    },
    {
      target: 'dashboard',
      url: origins.APP_ORIGIN,
      isUp: isOk,
      alert: {
        severity: 'critical',
        title: 'El panel de clientes no carga',
        detail: 'La página del panel (app) no responde correctamente.',
      },
    },
    {
      target: 'admin',
      url: origins.ADMIN_ORIGIN,
      isUp: isOk,
      alert: {
        severity: 'warning',
        title: 'La consola de administración no carga',
        detail: 'La página de la consola (admin) no responde correctamente.',
      },
    },
    {
      target: 'marketing',
      url: origins.MARKETING_ORIGIN,
      isUp: isOk,
      alert: {
        severity: 'warning',
        title: 'El sitio público no carga',
        detail: 'La página del sitio público no responde correctamente.',
      },
    },
    {
      target: 'dgii',
      url: dgiiUrl(origins.DGII_ENVIRONMENT, 'autenticacion', 'autenticacion/semilla'),
      isUp: (status) => status < 500,
      alert: {
        severity: 'warning',
        title: 'La DGII no responde',
        detail: `El servicio de autenticación de la DGII (${origins.DGII_ENVIRONMENT}) no responde. Los comprobantes que no se puedan enviar quedan firmados y se reenvían solos al volver, en contingencia (plan 9.1); revise el estado en el portal de la DGII y avise a los clientes si se prolonga.`,
      },
    },
  ];
}

/** The `YYYY-MM` of `at` in Dominican time. */
const monthOf = (at: Date): string => dominicanDate(at).slice(0, 7);

/** The first instant of a Dominican month and of the one after it. */
function monthBounds(month: string): { start: Date; end: Date } {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const start = new Date(Date.UTC(year, number - 1, 1) - DOMINICAN_OFFSET_MS);
  const end = new Date(Date.UTC(year, number, 1) - DOMINICAN_OFFSET_MS);
  return { start, end };
}

export interface ProbesDependencies {
  origins: ProbeOrigins;
  now: () => Date;
  fetch?: typeof fetch;
}

/**
 * Probes what customers and DGII depend on, from outside the request path (implementation plan
 * 12.1): the page or health check of each target, every minute. Its results are the alerts for a
 * lasting outage and the month's availability against `SLA_TARGET_AVAILABILITY`.
 *
 * A probe from the API's own process cannot see the process itself being down: an external uptime
 * monitor covers that (MONITORING.md).
 */
export function createProbes({ origins, now, fetch: fetchFn = fetch }: ProbesDependencies) {
  const targets = specs(origins);

  async function probe(spec: ProbeSpec): Promise<void> {
    const startedAt = performance.now();
    let ok: boolean;
    try {
      const res = await fetchFn(spec.url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      await res.body?.cancel();
      ok = spec.isUp(res.status);
    } catch {
      ok = false;
    }
    const latencyMs = Math.round(performance.now() - startedAt);
    const at = now();
    await ProbeState.updateOne(
      { target: spec.target },
      {
        $set: { ok, checkedAt: at, latencyMs },
        $push: { recent: { $each: [ok], $slice: -OUTAGE_AFTER_FAILURES } },
      },
      { upsert: true },
    );
    await ProbeTotals.updateOne(
      { target: spec.target, hour: new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS) },
      { $inc: { checks: 1, failures: ok ? 0 : 1 } },
      { upsert: true },
    );
  }

  const failingFor = (recent: boolean[]): number => recent.length - (recent.lastIndexOf(true) + 1);

  async function sla(): Promise<SlaStatus> {
    const at = now();
    const month = monthOf(at);
    const { start, end } = monthBounds(month);
    const [totals] = await ProbeTotals.aggregate<{ checks: number; failures: number }>([
      { $match: { target: 'api', hour: { $gte: start, $lt: end } } },
      { $group: { _id: null, checks: { $sum: '$checks' }, failures: { $sum: '$failures' } } },
    ]);
    const checks = totals?.checks ?? 0;
    const failures = totals?.failures ?? 0;
    const minutesInMonth = (end.getTime() - start.getTime()) / MINUTE_MS;
    return {
      month,
      targetAvailability: SLA_TARGET_AVAILABILITY,
      budgetMinutes: Math.round(minutesInMonth * (1 - SLA_TARGET_AVAILABILITY)),
      downtimeMinutes: Math.round((failures * PROBE_INTERVAL_MS) / MINUTE_MS),
      availability: checks === 0 ? null : (checks - failures) / checks,
    };
  }

  return {
    /** Probes every target, at the same time. */
    async probeAll(): Promise<void> {
      await Promise.all(targets.map(probe));
    },

    /** The latest probe of each target. */
    async services(): Promise<ServiceStatus[]> {
      const states = await ProbeState.find();
      return PROBE_TARGETS.flatMap((target) => {
        const state = states.find((candidate) => candidate.target === target);
        return state
          ? [
              {
                target,
                ok: state.ok,
                checkedAt: state.checkedAt.toISOString(),
                latencyMs: state.latencyMs,
                failingFor: failingFor(state.recent),
              },
            ]
          : [];
      });
    },

    sla,

    /** Alerts for targets failing in a row, per source: DGII on its own, the rest together. */
    async outageAlerts(): Promise<{ dgii: Alert[]; surfaces: Alert[] }> {
      const states = await ProbeState.find();
      const result = { dgii: [] as Alert[], surfaces: [] as Alert[] };
      for (const spec of targets) {
        const recent = states.find((state) => state.target === spec.target)?.recent ?? [];
        if (failingFor(recent) < OUTAGE_AFTER_FAILURES) continue;
        (spec.target === 'dgii' ? result.dgii : result.surfaces).push({
          key: `outage:${spec.target}`,
          ...spec.alert,
        });
      }
      return result;
    },

    /** Alerts for the month's downtime having used up half, then all, of what the target allows. */
    async slaAlerts(): Promise<Alert[]> {
      const { month, budgetMinutes, downtimeMinutes, targetAvailability } = await sla();
      const used = `${downtimeMinutes} de los ${budgetMinutes} minutos de caída que permite en ${month} la disponibilidad comprometida de ${(targetAvailability * 100).toFixed(1)}%`;
      if (downtimeMinutes >= budgetMinutes) {
        return [
          {
            key: 'sla:breached',
            severity: 'critical',
            title: 'Se incumplió la disponibilidad comprometida',
            detail: `Se han consumido ${used}.`,
          },
        ];
      }
      if (downtimeMinutes >= budgetMinutes * SLA_WARNING_SHARE) {
        return [
          {
            key: 'sla:at-risk',
            severity: 'warning',
            title: 'La disponibilidad del mes está en riesgo',
            detail: `Se han consumido ${used}.`,
          },
        ];
      }
      return [];
    },
  };
}

export type Probes = ReturnType<typeof createProbes>;
