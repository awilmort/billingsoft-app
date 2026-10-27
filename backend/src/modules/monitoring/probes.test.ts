import { SLA_TARGET_AVAILABILITY } from '@billingsoft/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { TEST_ADMIN_ORIGIN, TEST_APP_ORIGIN, TEST_MARKETING_ORIGIN } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { ProbeTotals } from './monitoring.model';
import { createProbes, OUTAGE_AFTER_FAILURES, PROBE_INTERVAL_MS } from './probes';

useTestDatabase();

const ORIGINS = {
  APP_ORIGIN: TEST_APP_ORIGIN,
  ADMIN_ORIGIN: TEST_ADMIN_ORIGIN,
  MARKETING_ORIGIN: TEST_MARKETING_ORIGIN,
  DGII_ENVIRONMENT: 'testecf',
} as const;
const DGII_URL = 'https://ecf.dgii.gov.do/testecf/autenticacion/api/autenticacion/semilla';

let now: Date;
/** What each URL answers: a status, or `'down'` for a refused connection. */
let answers: Map<string, number | 'down'>;
let requested: string[];
let probes: ReturnType<typeof createProbes>;

const fakeFetch = ((url: string | URL) => {
  const target = String(url);
  requested.push(target);
  const answer = answers.get(target) ?? 200;
  if (answer === 'down') return Promise.reject(new TypeError('fetch failed'));
  return Promise.resolve(new Response('', { status: answer }));
}) as typeof fetch;

beforeEach(() => {
  now = new Date('2026-10-22T12:00:00Z');
  answers = new Map();
  requested = [];
  probes = createProbes({ origins: ORIGINS, now: () => now, fetch: fakeFetch });
});

async function probeTimes(count: number) {
  for (let i = 0; i < count; i += 1) {
    await probes.probeAll();
    now = new Date(now.getTime() + PROBE_INTERVAL_MS);
  }
}

describe('probes', () => {
  it('probes the browser chain, the three surfaces and DGII’s semilla, and reports each', async () => {
    await probes.probeAll();

    expect(requested.sort()).toEqual(
      [
        `${TEST_APP_ORIGIN}/api/health`,
        TEST_APP_ORIGIN,
        TEST_ADMIN_ORIGIN,
        TEST_MARKETING_ORIGIN,
        DGII_URL,
      ].sort(),
    );
    const services = await probes.services();
    expect(services.map((service) => [service.target, service.ok, service.failingFor])).toEqual([
      ['api', true, 0],
      ['dashboard', true, 0],
      ['admin', true, 0],
      ['marketing', true, 0],
      ['dgii', true, 0],
    ]);
    expect(await probes.outageAlerts()).toEqual({ dgii: [], surfaces: [] });
  });

  it('calls a lasting DGII outage an outage, but not a blip', async () => {
    answers.set(DGII_URL, 'down');
    await probeTimes(OUTAGE_AFTER_FAILURES - 1);
    expect((await probes.outageAlerts()).dgii).toEqual([]);

    await probeTimes(1);
    const { dgii, surfaces } = await probes.outageAlerts();
    expect(dgii).toMatchObject([{ key: 'outage:dgii', severity: 'warning' }]);
    expect(dgii[0]!.detail).toContain('testecf');
    expect(surfaces).toEqual([]);

    // One answer ends it.
    answers.delete(DGII_URL);
    await probeTimes(1);
    expect((await probes.outageAlerts()).dgii).toEqual([]);
  });

  it('treats a DGII server error or a hang as down, and any other answer as up', async () => {
    for (const [answer, up] of [
      [500, false],
      [503, false],
      [400, true],
      [200, true],
    ] as const) {
      answers.set(DGII_URL, answer);
      await probeTimes(OUTAGE_AFTER_FAILURES);
      expect((await probes.outageAlerts()).dgii.length === 0).toBe(up);
    }
  });

  it('holds a failed health check against the API as critical and a failed page as a warning', async () => {
    answers.set(`${TEST_APP_ORIGIN}/api/health`, 503);
    answers.set(TEST_MARKETING_ORIGIN, 502);
    await probeTimes(OUTAGE_AFTER_FAILURES);

    const { surfaces } = await probes.outageAlerts();
    expect(surfaces.map((alert) => [alert.key, alert.severity]).sort()).toEqual([
      ['outage:api', 'critical'],
      ['outage:marketing', 'warning'],
    ]);
  });

  it('counts the month’s probes and failures of the API', async () => {
    answers.set(`${TEST_APP_ORIGIN}/api/health`, 503);
    await probeTimes(2);
    answers.delete(`${TEST_APP_ORIGIN}/api/health`);
    await probeTimes(8);

    const sla = await probes.sla();
    expect(sla).toMatchObject({
      month: '2026-10',
      targetAvailability: SLA_TARGET_AVAILABILITY,
      downtimeMinutes: 2,
      availability: 0.8,
    });
    // 0.5% of the 31 days of October.
    expect(sla.budgetMinutes).toBe(223);
  });

  it('has no availability before the first probe', async () => {
    expect(await probes.sla()).toMatchObject({ downtimeMinutes: 0, availability: null });
  });

  it('measures the month in Dominican time', async () => {
    // 02:00 UTC on 1 November is still 22:00 on 31 October in Santo Domingo.
    now = new Date('2026-11-01T02:00:00Z');
    await probes.probeAll();
    expect((await probes.sla()).month).toBe('2026-10');

    now = new Date('2026-11-01T04:30:00Z');
    expect(await probes.sla()).toMatchObject({ month: '2026-11', availability: null });
  });

  async function downFor(minutes: number) {
    await ProbeTotals.create({
      target: 'api',
      hour: new Date('2026-10-22T11:00:00Z'),
      checks: 1_000,
      failures: minutes,
    });
  }

  it('warns when half the month’s downtime budget is used, and escalates when all of it is', async () => {
    await downFor(50);
    expect(await probes.slaAlerts()).toEqual([]);

    await ProbeTotals.updateOne({ target: 'api' }, { failures: 120 });
    expect(await probes.slaAlerts()).toMatchObject([{ key: 'sla:at-risk', severity: 'warning' }]);

    await ProbeTotals.updateOne({ target: 'api' }, { failures: 223 });
    expect(await probes.slaAlerts()).toMatchObject([{ key: 'sla:breached', severity: 'critical' }]);
  });

  it('does not count DGII’s or a page’s downtime against the commitment', async () => {
    answers.set(DGII_URL, 'down');
    answers.set(TEST_MARKETING_ORIGIN, 'down');
    await probeTimes(5);

    expect(await probes.sla()).toMatchObject({ downtimeMinutes: 0, availability: 1 });
  });
});
