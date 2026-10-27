import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  createRequestMetrics,
  MAX_P95_MS,
  TRAFFIC_MIN_REQUESTS,
  TRAFFIC_WINDOW_MS,
} from './requestMetrics';

let now = new Date('2026-10-22T12:00:00Z');
const metrics = () => createRequestMetrics(() => now);

function recordMany(m: ReturnType<typeof metrics>, count: number, status: number, ms: number) {
  for (let i = 0; i < count; i += 1) m.record(status, ms);
}

describe('request metrics', () => {
  it('summarizes the requests of the window: count, server errors, error rate and p95', () => {
    const m = metrics();
    expect(m.summary()).toEqual({
      windowMinutes: 5,
      requests: 0,
      serverErrors: 0,
      errorRate: null,
      p95Ms: null,
    });

    recordMany(m, 18, 200, 100);
    recordMany(m, 1, 404, 100);
    recordMany(m, 1, 500, 900);

    expect(m.summary()).toEqual({
      windowMinutes: 5,
      requests: 20,
      serverErrors: 1,
      errorRate: 0.05,
      p95Ms: 100,
    });
  });

  it('forgets requests older than the window', () => {
    const m = metrics();
    recordMany(m, 5, 500, 100);
    now = new Date(now.getTime() + TRAFFIC_WINDOW_MS + 1);
    recordMany(m, 1, 200, 50);

    expect(m.summary()).toMatchObject({ requests: 1, serverErrors: 0 });
  });

  it('alerts on a high share of server errors, but not on client errors', () => {
    const errors = metrics();
    recordMany(errors, 19, 200, 50);
    recordMany(errors, 1, 500, 50);
    expect(errors.alerts()).toMatchObject([{ key: 'api:error-rate', severity: 'critical' }]);

    const clientErrors = metrics();
    recordMany(clientErrors, 10, 200, 50);
    recordMany(clientErrors, 10, 401, 50);
    expect(clientErrors.alerts()).toEqual([]);
  });

  it('alerts on slow responses', () => {
    const m = metrics();
    recordMany(m, 18, 200, 50);
    recordMany(m, 2, 200, MAX_P95_MS);

    expect(m.alerts()).toMatchObject([{ key: 'api:latency', severity: 'warning' }]);
  });

  it('says nothing about a rate from too few requests', () => {
    const m = metrics();
    recordMany(m, TRAFFIC_MIN_REQUESTS - 1, 500, MAX_P95_MS);

    expect(m.alerts()).toEqual([]);
  });

  it('records served requests through the middleware, leaving out the health check', async () => {
    const m = metrics();
    const app = express();
    app.use(m.middleware);
    app.get('/api/health', (_req, res) => void res.json({}));
    app.get('/api/thing', (_req, res) => void res.status(500).json({}));

    await request(app).get('/api/health');
    await request(app).get('/api/health?probe=1');
    await request(app).get('/api/thing');

    expect(m.summary()).toMatchObject({ requests: 1, serverErrors: 1 });
  });
});
