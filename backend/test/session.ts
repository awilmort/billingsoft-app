import type { Express } from 'express';
import request from 'supertest';
import { expect } from 'vitest';
import { SESSION_COOKIE } from '../src/modules/sessions/session.service';
import { browserHeaders } from './app';
import { PASSWORD } from './fixtures';

/** The session token a response set, or undefined. */
export function sessionTokenFrom(res: { headers: Record<string, unknown> }): string | undefined {
  const cookies = (res.headers['set-cookie'] as string[] | undefined) ?? [];
  const cookie = cookies.find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  const value = cookie?.split(';')[0]?.slice(SESSION_COOKIE.length + 1);
  return value || undefined;
}

export const sessionCookie = (token: string) => `${SESSION_COOKIE}=${token}`;

/** Signs in to the dashboard through the real login endpoint; returns the session token. */
export async function loginToDashboard(app: Express, email: string, password = PASSWORD) {
  const res = await request(app)
    .post('/api/auth/login')
    .set(browserHeaders)
    .send({ email, password });
  expect(res.status).toBe(204);
  return sessionTokenFrom(res)!;
}
