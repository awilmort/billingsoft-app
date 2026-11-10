import { apiErrorBodySchema, meResponseSchema } from '@billingsoft/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browserHeaders, buildTestApp, type TestClock, type TestOutbox } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { hashPassword } from '../../lib/password';
import { CLIENT_IP_HEADER, EDGE_SECRET_HEADER } from '../../middleware/edge';
import { OrganizationMembership } from '../memberships/membership.model';
import { Organization } from '../organizations/organization.model';
import { Session } from '../sessions/session.model';
import { SESSION_COOKIE } from '../sessions/session.service';
import { User } from '../users/user.model';
import { BASE_LOCK_MS, MAX_FAILED_LOGINS } from './lockout';

useTestDatabase();

const EMAIL = 'ana@example.com';
const PASSWORD = 'una contraseña larga y segura';
const NEW_PASSWORD = 'otra contraseña distinta y larga';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let app: Express;
let outbox: TestOutbox;
let clock: TestClock;

beforeEach(async () => {
  ({ app, outbox, clock } = buildTestApp());
  await User.create({ email: EMAIL, name: 'Ana', passwordHash: await hashPassword(PASSWORD) });
});

const errorOf = (res: { body: unknown }) => apiErrorBodySchema.parse(res.body).error;

/** The session token a response set, or undefined. */
function sessionTokenFrom(res: { headers: Record<string, unknown> }): string | undefined {
  const cookies = (res.headers['set-cookie'] as string[] | undefined) ?? [];
  const cookie = cookies.find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  const value = cookie?.split(';')[0]?.slice(SESSION_COOKIE.length + 1);
  return value || undefined;
}

const post = (path: string, body: object = {}, token?: string) => {
  const req = request(app).post(`/api${path}`).set(browserHeaders).send(body);
  return token ? req.set('Cookie', `${SESSION_COOKIE}=${token}`) : req;
};

const put = (path: string, body: object, token: string) =>
  request(app)
    .put(`/api${path}`)
    .set(browserHeaders)
    .set('Cookie', `${SESSION_COOKIE}=${token}`)
    .send(body);

const me = (token: string) =>
  request(app)
    .get('/api/me')
    .set(EDGE_SECRET_HEADER, browserHeaders[EDGE_SECRET_HEADER])
    .set('Cookie', `${SESSION_COOKIE}=${token}`);

async function login(email = EMAIL, password = PASSWORD): Promise<string> {
  const res = await post('/auth/login', { email, password });
  expect(res.status).toBe(204);
  return sessionTokenFrom(res)!;
}

describe('login and logout', () => {
  it('opens a session in a host-only, HttpOnly, Secure, SameSite=Lax cookie', async () => {
    const res = await post('/auth/login', { email: ' Ana@Example.com ', password: PASSWORD });

    expect(res.status).toBe(204);
    const cookie = (res.headers['set-cookie'] as unknown as string[])[0]!;
    expect(cookie).toMatch(/^__Host-bs_session=[A-Za-z0-9_-]{43};/);
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; Secure/);
    expect(cookie).toMatch(/; SameSite=Lax/);
    expect(cookie).toMatch(/; Path=\//);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it('identifies the user on later requests, then logout ends the session', async () => {
    const token = await login();

    const signedIn = await me(token);
    expect(signedIn.status).toBe(200);
    expect(meResponseSchema.parse(signedIn.body).user).toMatchObject({
      email: EMAIL,
      name: 'Ana',
      emailVerified: false,
    });

    const logout = await post('/auth/logout', {}, token);
    expect(logout.status).toBe(204);
    expect(logout.headers['set-cookie']?.[0]).toMatch(/^__Host-bs_session=;/);
    expect((await me(token)).status).toBe(401);
  });

  it('stores only a hash of the session token', async () => {
    const token = await login();
    const [session] = await Session.find();

    expect(session!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(session!.tokenHash).not.toContain(token);
  });

  it('replaces a session the browser already had (no session fixation)', async () => {
    const first = await login();
    const second = sessionTokenFrom(
      await post('/auth/login', { email: EMAIL, password: PASSWORD }, first),
    );

    expect(second).not.toBe(first);
    expect((await me(first)).status).toBe(401);
    expect((await me(second!)).status).toBe(200);
  });

  it.each([
    ['a wrong password', EMAIL, 'not the password at all'],
    ['an unknown email', 'nadie@example.com', PASSWORD],
  ])('answers %s with the same generic message', async (_case, email, password) => {
    const res = await post('/auth/login', { email, password });

    expect(res.status).toBe(401);
    expect(errorOf(res)).toEqual({
      code: 'UNAUTHENTICATED',
      message: 'Correo o contraseña incorrectos.',
    });
    expect(sessionTokenFrom(res)).toBeUndefined();
  });

  it('refuses a deactivated user with the same generic message', async () => {
    await User.updateOne({ email: EMAIL }, { isActive: false });

    const res = await post('/auth/login', { email: EMAIL, password: PASSWORD });

    expect(res.status).toBe(401);
    expect(errorOf(res).message).toBe('Correo o contraseña incorrectos.');
  });

  it('validates the body before checking anything', async () => {
    const res = await post('/auth/login', { email: 'not-an-email', password: '' });

    expect(res.status).toBe(400);
    expect(errorOf(res)).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(Object.keys(errorOf(res).fields!)).toEqual(['email', 'password']);
  });
});

describe('the active Organization', () => {
  async function addMembership(rnc: string) {
    const user = await User.findOne({ email: EMAIL });
    const organization = await Organization.create({ razonSocial: rnc, rnc, plan: 'essential' });
    await OrganizationMembership.create({
      userId: user!._id,
      organizationId: organization._id,
      roleId: new Types.ObjectId(),
    });
    return organization._id;
  }

  const activeOrganizationOf = async (token: string) =>
    meResponseSchema.parse((await me(token)).body).activeOrganization?.id ?? null;

  it('is selected automatically when the user belongs to exactly one', async () => {
    const organizationId = await addMembership('101000001');
    expect(await activeOrganizationOf(await login())).toBe(String(organizationId));
  });

  it('is left for the user to pick when they belong to several', async () => {
    await addMembership('101000001');
    await addMembership('101000002');
    expect(await activeOrganizationOf(await login())).toBeNull();
  });
});

describe('account lockout', () => {
  const failLogin = () => post('/auth/login', { email: EMAIL, password: 'wrong password!!' });

  it(`locks the account for 15 minutes after ${MAX_FAILED_LOGINS} wrong passwords`, async () => {
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) expect((await failLogin()).status).toBe(401);

    const whileLocked = await post('/auth/login', { email: EMAIL, password: PASSWORD });
    expect(whileLocked.status).toBe(429);
    expect(errorOf(whileLocked).code).toBe('RATE_LIMITED');

    clock.advance(BASE_LOCK_MS - MINUTE);
    expect((await post('/auth/login', { email: EMAIL, password: PASSWORD })).status).toBe(429);

    clock.advance(MINUTE);
    expect((await post('/auth/login', { email: EMAIL, password: PASSWORD })).status).toBe(204);
  });

  it('locks under simultaneous wrong passwords too', async () => {
    await Promise.all(Array.from({ length: MAX_FAILED_LOGINS }, failLogin));

    expect((await post('/auth/login', { email: EMAIL, password: PASSWORD })).status).toBe(429);
  });

  it('doubles the lock each time it recurs without a successful login', async () => {
    // Each round from its own client IP: the per-IP rate limit counts in real time, not the test
    // clock, and must not be what answers here.
    const from = (ip: string, password: string) =>
      post('/auth/login', { email: EMAIL, password }).set(CLIENT_IP_HEADER, ip);

    for (let i = 0; i < MAX_FAILED_LOGINS; i++) await from('198.51.100.1', 'wrong password!!');
    clock.advance(BASE_LOCK_MS);
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) await from('198.51.100.2', 'wrong password!!');

    clock.advance(BASE_LOCK_MS);
    expect((await from('198.51.100.3', PASSWORD)).status).toBe(429);
    clock.advance(BASE_LOCK_MS);
    expect((await from('198.51.100.3', PASSWORD)).status).toBe(204);
  });

  it('forgets earlier failures after a successful login', async () => {
    for (let i = 0; i < MAX_FAILED_LOGINS - 1; i++) await failLogin();
    await login();
    for (let i = 0; i < MAX_FAILED_LOGINS - 1; i++) await failLogin();

    expect((await post('/auth/login', { email: EMAIL, password: PASSWORD })).status).toBe(204);
  });
});

describe('login rate limiting (per client IP + email)', () => {
  const attempt = (email: string, ip: string) =>
    post('/auth/login', { email, password: 'wrong password!!' }).set(CLIENT_IP_HEADER, ip);

  it('slows down repeated failures from one client for one email', async () => {
    // An unknown email: never locks, so only the rate limit can stop it.
    for (let i = 0; i < 10; i++)
      expect((await attempt('nadie@example.com', '203.0.113.7')).status).toBe(401);

    expect((await attempt('nadie@example.com', '203.0.113.7')).status).toBe(429);
    expect((await attempt('nadie@example.com', '203.0.113.8')).status).toBe(401);
    expect((await attempt('otro@example.com', '203.0.113.7')).status).toBe(401);
  });
});

describe('sessions expire', () => {
  it('after 7 days without use', async () => {
    const token = await login();

    clock.advance(7 * DAY - MINUTE);
    expect((await me(token)).status).toBe(200);
    clock.advance(7 * DAY - MINUTE);
    expect((await me(token)).status).toBe(200);
    clock.advance(7 * DAY + MINUTE);
    expect((await me(token)).status).toBe(401);
  });

  it('after 30 days however much they are used', async () => {
    const token = await login();

    for (let day = 6; day < 30; day += 6) {
      clock.advance(6 * DAY);
      expect((await me(token)).status).toBe(200);
    }
    clock.advance(6 * DAY);
    expect((await me(token)).status).toBe(401);
  });
});

describe('changing the password', () => {
  it('ends every other session and rotates the current one', async () => {
    const current = await login();
    const otherDevice = await login();

    const res = await put(
      '/me/password',
      { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      current,
    );

    expect(res.status).toBe(204);
    const rotated = sessionTokenFrom(res)!;
    expect(rotated).not.toBe(current);
    expect((await me(rotated)).status).toBe(200);
    expect((await me(current)).status).toBe(401);
    expect((await me(otherDevice)).status).toBe(401);

    expect((await post('/auth/login', { email: EMAIL, password: PASSWORD })).status).toBe(401);
    expect((await post('/auth/login', { email: EMAIL, password: NEW_PASSWORD })).status).toBe(204);
  });

  it('requires the right current password', async () => {
    const token = await login();

    const res = await put(
      '/me/password',
      { currentPassword: 'wrong password!!', newPassword: NEW_PASSWORD },
      token,
    );

    expect(res.status).toBe(400);
    expect(errorOf(res).fields).toEqual({
      currentPassword: 'La contraseña actual no es correcta.',
    });
  });

  it('enforces the password policy', async () => {
    const token = await login();

    const res = await put(
      '/me/password',
      { currentPassword: PASSWORD, newPassword: 'short' },
      token,
    );

    expect(res.status).toBe(400);
    expect(errorOf(res).fields?.newPassword).toMatch(/al menos 12/);
  });

  it('requires a session', async () => {
    const res = await request(app)
      .put('/api/me/password')
      .set(browserHeaders)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

    expect(res.status).toBe(401);
  });
});

describe('deactivating a user', () => {
  it('ends their open sessions on the next request', async () => {
    const token = await login();
    await User.updateOne({ email: EMAIL }, { isActive: false });

    expect((await me(token)).status).toBe(401);
    expect(await Session.countDocuments()).toBe(0);
  });
});

describe('password reset', () => {
  const requestReset = (email: string) => post('/auth/password-reset', { email });
  const confirmReset = (token: string, newPassword = NEW_PASSWORD) =>
    post('/auth/password-reset/confirm', { token, newPassword });

  it('answers the same whether or not the address has an account', async () => {
    const known = await requestReset(EMAIL);
    const unknown = await requestReset('nadie@example.com');

    expect(known.status).toBe(204);
    expect(unknown.status).toBe(204);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));
    expect(outbox.messages[0]!.to).toBe(EMAIL);
  });

  it('emails a link to the dashboard that sets a new password and ends every session', async () => {
    const before = await login();
    await requestReset(EMAIL);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));
    expect(outbox.messages[0]!.text).toContain(
      'http://app.localhost:3000/restablecer-contrasena?token=',
    );

    expect((await confirmReset(outbox.latestTokenFor(EMAIL))).status).toBe(204);

    expect((await me(before)).status).toBe(401);
    expect((await post('/auth/login', { email: EMAIL, password: PASSWORD })).status).toBe(401);
    expect((await post('/auth/login', { email: EMAIL, password: NEW_PASSWORD })).status).toBe(204);
  });

  it('accepts each link once', async () => {
    await requestReset(EMAIL);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));
    const token = outbox.latestTokenFor(EMAIL);

    expect((await confirmReset(token)).status).toBe(204);
    const reused = await confirmReset(token, 'yet another long password');
    expect(reused.status).toBe(400);
    expect(errorOf(reused).message).toBe('El enlace no es válido o ya venció.');
  });

  it('expires links after 10 minutes', async () => {
    await requestReset(EMAIL);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));

    clock.advance(10 * MINUTE);
    expect((await confirmReset(outbox.latestTokenFor(EMAIL))).status).toBe(400);
  });

  it('keeps only the newest link valid', async () => {
    await requestReset(EMAIL);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));
    const older = outbox.latestTokenFor(EMAIL);
    await requestReset(EMAIL);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(2));

    expect((await confirmReset(older)).status).toBe(400);
    expect((await confirmReset(outbox.latestTokenFor(EMAIL))).status).toBe(204);
  });

  it('lifts a lockout and verifies the email (the link proves control of the inbox)', async () => {
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) {
      await post('/auth/login', { email: EMAIL, password: 'wrong password!!' });
    }
    await requestReset(EMAIL);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));
    await confirmReset(outbox.latestTokenFor(EMAIL));

    const token = await login(EMAIL, NEW_PASSWORD);
    expect(meResponseSchema.parse((await me(token)).body).user.emailVerified).toBe(true);
  });

  it('rejects an unknown token', async () => {
    expect((await confirmReset('made-up-token')).status).toBe(400);
  });

  it('limits how many reset emails one client can trigger for an address', async () => {
    for (let i = 0; i < 5; i++) expect((await requestReset(EMAIL)).status).toBe(204);
    expect((await requestReset(EMAIL)).status).toBe(429);
  });
});

describe('email verification', () => {
  it('emails a 24-hour link that marks the email verified', async () => {
    const token = await login();

    expect((await post('/auth/email-verification', {}, token)).status).toBe(204);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));
    expect(outbox.messages[0]!.text).toContain('http://app.localhost:3000/verificar-correo?token=');

    const confirm = await post('/auth/email-verification/confirm', {
      token: outbox.latestTokenFor(EMAIL),
    });
    expect(confirm.status).toBe(204);
    expect(meResponseSchema.parse((await me(token)).body).user.emailVerified).toBe(true);
  });

  it('expires links after 24 hours', async () => {
    const token = await login();
    await post('/auth/email-verification', {}, token);
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));

    clock.advance(DAY);
    const confirm = await post('/auth/email-verification/confirm', {
      token: outbox.latestTokenFor(EMAIL),
    });
    expect(confirm.status).toBe(400);
  });

  it('sends nothing once the email is verified', async () => {
    await User.updateOne({ email: EMAIL }, { emailVerifiedAt: new Date() });
    const token = await login();

    expect((await post('/auth/email-verification', {}, token)).status).toBe(204);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(outbox.messages).toHaveLength(0);
  });

  it('requires a session to request a link', async () => {
    expect((await post('/auth/email-verification')).status).toBe(401);
  });
});

describe('the browser API refuses', () => {
  it('requests that did not come through the frontend', async () => {
    const direct = await request(app)
      .post('/api/auth/login')
      .set('Origin', browserHeaders.Origin)
      .set('X-Requested-With', 'XMLHttpRequest')
      .send({ email: EMAIL, password: PASSWORD });
    const wrongSecret = await post('/auth/login', { email: EMAIL, password: PASSWORD }).set(
      EDGE_SECRET_HEADER,
      'not-the-secret',
    );

    expect(direct.status).toBe(403);
    expect(wrongSecret.status).toBe(403);
  });

  it('unsafe requests from a foreign origin', async () => {
    const res = await post('/auth/login', { email: EMAIL, password: PASSWORD }).set(
      'Origin',
      'https://evil.example.com',
    );

    expect(res.status).toBe(403);
    expect(sessionTokenFrom(res)).toBeUndefined();
  });

  it('unsafe requests without X-Requested-With', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set(EDGE_SECRET_HEADER, browserHeaders[EDGE_SECRET_HEADER])
      .set('Origin', browserHeaders.Origin)
      .send({ email: EMAIL, password: PASSWORD });

    expect(res.status).toBe(403);
  });

  it('registration: there is no such endpoint', async () => {
    const res = await post('/auth/register', { email: 'nuevo@example.com', password: PASSWORD });

    expect(res.status).toBe(404);
  });
});

describe('the health check', () => {
  it('stays reachable without the frontend (Render calls it directly)', async () => {
    expect((await request(app).get('/api/health')).status).toBe(200);
  });
});
