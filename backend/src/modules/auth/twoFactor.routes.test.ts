import {
  apiErrorBodySchema,
  meResponseSchema,
  platformMeResponseSchema,
  totpSetupResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  adminHeaders,
  browserHeaders,
  buildTestApp,
  TEST_TOTP_KEY,
  type TestClock,
} from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { createOperator, createUser, enableTotp, PASSWORD } from '../../../test/fixtures';
import { sessionCookie, sessionTokenFrom } from '../../../test/session';
import { createSecretBox } from '../../lib/secretBox';
import { totpCode } from '../../lib/totp';
import { PlatformAuditEvent } from '../platform/platformAuditEvent.model';
import { PlatformUser } from '../platform/platformUser.model';
import { User } from '../users/user.model';
import { MAX_FAILED_LOGINS } from './lockout';
import type { TwoFactorModel } from './twoFactor';

useTestDatabase();

const EMAIL = 'ana@billingsoft.test';
const STEP_MS = 30_000;

/** The two surfaces, whose accounts follow exactly the same two-step verification rules. */
const SURFACES = [
  {
    name: 'dashboard',
    headers: browserHeaders,
    base: '/api',
    model: User as TwoFactorModel,
    createAccount: () => createUser(EMAIL),
    totpEnabledIn: (body: unknown) => meResponseSchema.parse(body).user.totpEnabled,
  },
  {
    name: 'admin console',
    headers: adminHeaders,
    base: '/api/platform',
    model: PlatformUser as TwoFactorModel,
    createAccount: () => createOperator(EMAIL),
    totpEnabledIn: (body: unknown) => platformMeResponseSchema.parse(body).operator.totpEnabled,
  },
] as const;

const errorOf = (res: { body: unknown }) => apiErrorBodySchema.parse(res.body).error;

describe.each(SURFACES)('two-step verification on the $name', (surface) => {
  let app: Express;
  let clock: TestClock;
  let accountId: Types.ObjectId;

  beforeEach(async () => {
    ({ app, clock } = buildTestApp());
    accountId = await surface.createAccount();
  });

  const login = (body: object = {}) =>
    request(app)
      .post(`${surface.base}/auth/login`)
      .set(surface.headers)
      .send({ email: EMAIL, password: PASSWORD, ...body });

  async function signIn(body: object = {}): Promise<string> {
    const res = await login(body);
    expect(res.status).toBe(204);
    return sessionTokenFrom(res)!;
  }

  const as = (token: string) => ({
    me: () =>
      request(app)
        .get(`${surface.base}/me`)
        .set(surface.headers)
        .set('Cookie', sessionCookie(token)),
    post: (path: string, body: object = {}) =>
      request(app)
        .post(`${surface.base}/me/totp${path}`)
        .set(surface.headers)
        .set('Cookie', sessionCookie(token))
        .send(body),
  });

  /** Enrolls through the API; returns the secret, with the clock on a fresh step. */
  async function enroll(token: string): Promise<string> {
    const { secret } = totpSetupResponseSchema.parse((await as(token).post('')).body);
    expect((await as(token).post('/confirm', { code: totpCode(secret, clock.now()) })).status).toBe(
      204,
    );
    clock.advance(STEP_MS);
    return secret;
  }

  it('is off by default: the password alone signs in', async () => {
    const token = await signIn();

    expect(surface.totpEnabledIn((await as(token).me()).body)).toBe(false);
  });

  it('turns on only once a code from the new secret confirms the app has it', async () => {
    const token = await signIn();

    const started = await as(token).post('');
    const { secret, uri } = totpSetupResponseSchema.parse(started.body);
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(uri).toContain(
      `otpauth://totp/BillingSoft%3A${encodeURIComponent(EMAIL)}?secret=${secret}`,
    );
    // Started, not on: the password alone still signs in.
    expect(surface.totpEnabledIn((await as(token).me()).body)).toBe(false);
    expect((await login()).status).toBe(204);

    const wrong = await as(token).post('/confirm', { code: '000000' });
    expect(wrong.status).toBe(400);
    expect(errorOf(wrong).fields).toHaveProperty('code');

    expect((await as(token).post('/confirm', { code: totpCode(secret, clock.now()) })).status).toBe(
      204,
    );
    expect(surface.totpEnabledIn((await as(token).me()).body)).toBe(true);
  });

  it('then asks for the code after a right password, without counting that as a failure', async () => {
    const secret = await enableTotp(surface.model, accountId);

    for (let i = 0; i < MAX_FAILED_LOGINS + 1; i++) {
      const res = await login();
      expect(res.status).toBe(401);
      expect(errorOf(res).code).toBe('TOTP_REQUIRED');
      expect(sessionTokenFrom(res)).toBeUndefined();
    }

    expect((await login({ totpCode: totpCode(secret, clock.now()) })).status).toBe(204);
  });

  it('never reveals that it is on before the password is right', async () => {
    await enableTotp(surface.model, accountId);

    const res = await login({ password: 'not the password!!' });

    expect(errorOf(res)).toEqual({
      code: 'UNAUTHENTICATED',
      message: 'Correo o contraseña incorrectos.',
    });
  });

  it('refuses a wrong code, counting it toward the lockout', async () => {
    const secret = await enableTotp(surface.model, accountId);
    const wrongCode = totpCode(secret, clock.now()) === '000000' ? '111111' : '000000';

    for (let i = 0; i < MAX_FAILED_LOGINS; i++) {
      const res = await login({ totpCode: wrongCode });
      expect(errorOf(res)).toEqual({
        code: 'UNAUTHENTICATED',
        message: 'El código de verificación no es correcto.',
      });
    }

    expect((await login({ totpCode: totpCode(secret, clock.now()) })).status).toBe(429);
  });

  it('accepts each code once, even for two simultaneous logins', async () => {
    const secret = await enableTotp(surface.model, accountId);
    const code = totpCode(secret, clock.now());

    const results = await Promise.all([login({ totpCode: code }), login({ totpCode: code })]);

    expect(results.map((res) => res.status).sort()).toEqual([204, 401]);
    expect((await login({ totpCode: code })).status).toBe(401);
  });

  it('signs out every other session when turned on', async () => {
    const otherDevice = await signIn();
    const token = await signIn();

    await enroll(token);

    expect((await as(token).me()).status).toBe(200);
    expect((await as(otherDevice).me()).status).toBe(401);
  });

  it('turns off only with the current password', async () => {
    const token = await signIn();
    await enroll(token);

    const wrong = await as(token).post('/disable', { password: 'not the password!!' });
    expect(wrong.status).toBe(400);
    expect(errorOf(wrong).fields).toEqual({ password: 'La contraseña no es correcta.' });
    expect(surface.totpEnabledIn((await as(token).me()).body)).toBe(true);

    expect((await as(token).post('/disable', { password: PASSWORD })).status).toBe(204);
    expect(surface.totpEnabledIn((await as(token).me()).body)).toBe(false);
    expect((await login()).status).toBe(204);
  });

  it('refuses to start again while it is on, and to confirm what was never started', async () => {
    const token = await signIn();
    expect((await as(token).post('/confirm', { code: '123456' })).status).toBe(409);

    await enroll(token);

    expect((await as(token).post('')).status).toBe(409);
  });

  it('stores the secret sealed, never as it is shown', async () => {
    const token = await signIn();
    const secret = await enroll(token);

    const stored = await surface.model.findById(accountId).select('+totpSecret');
    expect(stored!.totpSecret).toMatch(/^v1\./);
    expect(stored!.totpSecret).not.toContain(secret);
    expect(createSecretBox(TEST_TOTP_KEY).decrypt(stored!.totpSecret!)).toBe(secret);
  });

  it('requires a session', async () => {
    const res = await request(app).post(`${surface.base}/me/totp`).set(surface.headers);

    expect(res.status).toBe(401);
  });
});

describe('two-step verification for operators', () => {
  it('records turning it on and off in the platform audit log', async () => {
    const { app, clock } = buildTestApp();
    const operatorId = await createOperator(EMAIL);
    const token = sessionTokenFrom(
      await request(app)
        .post('/api/platform/auth/login')
        .set(adminHeaders)
        .send({ email: EMAIL, password: PASSWORD }),
    )!;
    const post = (path: string, body: object = {}) =>
      request(app)
        .post(`/api/platform/me/totp${path}`)
        .set(adminHeaders)
        .set('Cookie', sessionCookie(token))
        .send(body);

    const { secret } = totpSetupResponseSchema.parse((await post('')).body);
    await post('/confirm', { code: totpCode(secret, clock.now()) });
    await post('/disable', { password: PASSWORD });

    const actions = (await PlatformAuditEvent.find({ actorId: operatorId }).sort({ _id: 1 })).map(
      (event) => event.action,
    );
    expect(actions).toEqual(['platform.login', 'platform.totp_enabled', 'platform.totp_disabled']);
  });

  it("never lets a dashboard user's session change an operator's settings", async () => {
    const { app } = buildTestApp();
    await createUser(EMAIL);
    const userToken = sessionTokenFrom(
      await request(app)
        .post('/api/auth/login')
        .set(browserHeaders)
        .send({ email: EMAIL, password: PASSWORD }),
    )!;

    const res = await request(app)
      .post('/api/platform/me/totp')
      .set(adminHeaders)
      .set('Cookie', sessionCookie(userToken));

    expect(res.status).toBe(401);
  });
});
