import type { ApiTraffic } from '@billingsoft/shared';
import type { RequestHandler } from 'express';
import type { Alert } from './alerts';

/** The window the API's error rate and latency are judged over. */
export const TRAFFIC_WINDOW_MS = 5 * 60 * 1000;
/** Fewer requests than this in the window say nothing about a rate. */
export const TRAFFIC_MIN_REQUESTS = 20;
/** A share of server errors (5xx) at or above this is an alert. */
export const MAX_SERVER_ERROR_RATE = 0.05;
/**
 * A 95th-percentile latency at or above this is an alert. Generous on purpose: issuing a document
 * waits for DGII, which publishes no latency figure and can take several seconds.
 */
export const MAX_P95_MS = 5000;

/** More samples than this are never kept, however busy the window. */
const MAX_SAMPLES = 20_000;
/** Render calls this every few seconds; it would drown the real traffic. */
const HEALTH_PATH = '/api/health';

interface Sample {
  at: number;
  status: number;
  ms: number;
}

export interface RequestMetrics {
  /** Records every request but the health check once it has been answered. */
  middleware: RequestHandler;
  record(status: number, ms: number): void;
  summary(): ApiTraffic;
  /** Alerts for an error rate or latency over their limits. */
  alerts(): Alert[];
}

/**
 * The API's own error rate and latency (implementation plan 12.1) over the last few minutes, kept
 * in this process's memory: each instance judges the traffic it served, and a restart starts the
 * window afresh.
 */
export function createRequestMetrics(now: () => Date): RequestMetrics {
  let samples: Sample[] = [];

  function current(): Sample[] {
    const since = now().getTime() - TRAFFIC_WINDOW_MS;
    samples = samples.filter((sample) => sample.at >= since);
    return samples;
  }

  function record(status: number, ms: number): void {
    samples.push({ at: now().getTime(), status, ms });
    if (samples.length > MAX_SAMPLES) samples.splice(0, samples.length - MAX_SAMPLES);
  }

  function summary(): ApiTraffic {
    const window = current();
    const serverErrors = window.filter((sample) => sample.status >= 500).length;
    const sorted = window.map((sample) => sample.ms).sort((a, b) => a - b);
    return {
      windowMinutes: TRAFFIC_WINDOW_MS / 60_000,
      requests: window.length,
      serverErrors,
      errorRate: window.length === 0 ? null : serverErrors / window.length,
      p95Ms: sorted.length === 0 ? null : sorted[Math.ceil(sorted.length * 0.95) - 1]!,
    };
  }

  return {
    middleware(req, res, next) {
      const startedAt = performance.now();
      res.on('finish', () => {
        if (req.originalUrl.split('?')[0] !== HEALTH_PATH) {
          record(res.statusCode, performance.now() - startedAt);
        }
      });
      next();
    },
    record,
    summary,
    alerts() {
      const { requests, serverErrors, errorRate, p95Ms } = summary();
      if (requests < TRAFFIC_MIN_REQUESTS) return [];
      const alerts: Alert[] = [];
      const minutes = TRAFFIC_WINDOW_MS / 60_000;
      if (errorRate !== null && errorRate >= MAX_SERVER_ERROR_RATE) {
        alerts.push({
          key: 'api:error-rate',
          severity: 'critical',
          title: 'La API responde con muchos errores',
          detail: `${serverErrors} de ${requests} solicitudes (${(errorRate * 100).toFixed(1)}%) fallaron con error del servidor en los últimos ${minutes} minutos.`,
        });
      }
      if (p95Ms !== null && p95Ms >= MAX_P95_MS) {
        alerts.push({
          key: 'api:latency',
          severity: 'warning',
          title: 'La API responde lento',
          detail: `El 95% de las solicitudes de los últimos ${minutes} minutos tardó ${Math.round(p95Ms)} ms o menos; el límite es ${MAX_P95_MS} ms.`,
        });
      }
      return alerts;
    },
  };
}
