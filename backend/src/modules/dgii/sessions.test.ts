import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestClock } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { FakeDgii } from '../../../test/fakeDgii';
import { createIssuer } from '../../../test/fixtures';
import { runAsPlatform, runWithTenant, TenantIsolationError } from '../../tenancy/tenantContext';
import { createCertificateCustody } from '../certificates/certificateCustody';
import { SigningEvent } from '../certificates/signingEvent.model';
import { DgiiRequestError } from './http';
import { createDgiiSessions, REFRESH_MARGIN_MS, type DgiiSessions } from './sessions';

useTestDatabase();

const logger = pino({ level: 'silent' });
const MINUTE = 60_000;

let clock: TestClock;
let dgii: FakeDgii;
let sessions: DgiiSessions;
let orgA: Types.ObjectId;
let orgB: Types.ObjectId;

beforeEach(async () => {
  clock = new TestClock(new Date('2026-10-22T12:00:00Z'));
  dgii = new FakeDgii();
  dgii.now = clock.now;
  const custody = createCertificateCustody({
    dataKeys: new LocalDataKeys(),
    logger,
    now: clock.now,
  });
  sessions = createDgiiSessions({
    environment: 'testecf',
    custody,
    now: clock.now,
    fetch: dgii.fetch,
  });
  orgA = (await createIssuer(custody, dgii, '131000001')).organizationId;
  orgB = (await createIssuer(custody, dgii, '131000002')).organizationId;
});

const tokenFor = (organizationId: Types.ObjectId) =>
  runWithTenant(organizationId, () => sessions.token());

const semillaExchanges = () =>
  dgii.callsTo('autenticacion').filter((call) => call.path.endsWith('validarsemilla')).length;

describe('createDgiiSessions', () => {
  it('obtains a token with the Organization’s own certificate, and reuses it', async () => {
    const first = await tokenFor(orgA);
    const second = await tokenFor(orgA);

    expect(dgii.rncOf(first)).toBe('131000001');
    expect(second).toBe(first);
    expect(semillaExchanges()).toBe(1);
    expect(await runWithTenant(orgA, () => SigningEvent.find().lean())).toEqual([
      expect.objectContaining({ documentRef: 'semilla', actor: 'system:dgii-session' }),
    ]);
  });

  it('replaces the token 5 minutes before it expires, by its own lifetime, not DGII’s clock', async () => {
    // DGII's clock runs three hours ahead: its expiry, read as an instant, would look long past.
    dgii.now = () => new Date(clock.now().getTime() + 180 * MINUTE);
    const first = await tokenFor(orgA);

    clock.advance(60 * MINUTE - REFRESH_MARGIN_MS - 1);
    expect(await tokenFor(orgA)).toBe(first);

    clock.advance(1);
    const second = await tokenFor(orgA);
    expect(second).not.toBe(first);
    expect(dgii.rncOf(second)).toBe('131000001');
  });

  it('shares one semilla exchange among concurrent requests of one Organization', async () => {
    const tokens = await Promise.all(Array.from({ length: 5 }, () => tokenFor(orgA)));

    expect(new Set(tokens).size).toBe(1);
    expect(semillaExchanges()).toBe(1);
  });

  it('never gives one Organization’s token to another, even under parallel requests', async () => {
    const requests = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? orgA : orgB));

    const tokens = await Promise.all(
      requests.map(async (org) => ({ org, token: await tokenFor(org) })),
    );

    for (const { org, token } of tokens) {
      expect(dgii.rncOf(token)).toBe(org.equals(orgA) ? '131000001' : '131000002');
    }
    expect(new Set(tokens.map(({ token }) => token)).size).toBe(2);
    expect(semillaExchanges()).toBe(2);
  });

  it('refuses outside one Organization’s tenant context, without asking DGII', async () => {
    await expect(sessions.token()).rejects.toThrow(TenantIsolationError);
    await expect(
      runAsPlatform({ reason: 'test', actor: 'system:test', logger }, () => sessions.token()),
    ).rejects.toThrow(TenantIsolationError);
    expect(dgii.calls).toEqual([]);
  });

  it('obtains a new token after the current one is invalidated, keeping a newer one', async () => {
    const first = await tokenFor(orgA);
    await runWithTenant(orgA, () => sessions.invalidate(first));
    const second = await tokenFor(orgA);

    await runWithTenant(orgA, () => sessions.invalidate(first));

    expect(second).not.toBe(first);
    expect(await tokenFor(orgA)).toBe(second);
  });

  it('does not keep a refusal: the next request asks DGII again', async () => {
    dgii.failNext = new TypeError('fetch failed');
    await expect(tokenFor(orgA)).rejects.toThrow('fetch failed');

    expect(dgii.rncOf(await tokenFor(orgA))).toBe('131000001');
  });

  it('passes DGII’s refusal on for a certificate DGII does not know', async () => {
    const custody = createCertificateCustody({
      dataKeys: new LocalDataKeys(),
      logger,
      now: clock.now,
    });
    // Registered with another DGII than the one the sessions talk to.
    const { organizationId } = await createIssuer(custody, new FakeDgii(), '131000003');
    const strangers = createDgiiSessions({
      environment: 'testecf',
      custody,
      now: clock.now,
      fetch: dgii.fetch,
    });

    await expect(runWithTenant(organizationId, () => strangers.token())).rejects.toMatchObject(
      new DgiiRequestError(400, 'Tipo de certificado no admitido'),
    );
  });
});
