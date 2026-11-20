import type { Express } from 'express';
import request from 'supertest';
import { expect } from 'vitest';
import { adminHeaders } from './app';
import { createOperator, PASSWORD } from './fixtures';
import { sessionCookie, sessionTokenFrom } from './session';

/**
 * A platform operator signed in to the admin console through the real login endpoint: requests to
 * `/api/platform/*` as that operator.
 */
export async function operatorClient(app: Express, email = 'ops@billingsoft.net') {
  const operatorId = await createOperator(email);
  const login = await request(app)
    .post('/api/platform/auth/login')
    .set(adminHeaders)
    .send({ email, password: PASSWORD });
  expect(login.status).toBe(204);
  const cookie = sessionCookie(sessionTokenFrom(login)!);
  const as = (req: request.Test) => req.set(adminHeaders).set('Cookie', cookie);
  const url = (path: string) => `/api/platform${path}`;
  return {
    operatorId,
    email,
    get: (path: string) => as(request(app).get(url(path))),
    post: (path: string, body: object = {}) => as(request(app).post(url(path))).send(body),
    put: (path: string, body: object = {}) => as(request(app).put(url(path))).send(body),
    patch: (path: string, body: object = {}) => as(request(app).patch(url(path))).send(body),
    delete: (path: string) => as(request(app).delete(url(path))),
  };
}

export type OperatorClient = Awaited<ReturnType<typeof operatorClient>>;
