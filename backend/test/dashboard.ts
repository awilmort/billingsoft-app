import type { Express } from 'express';
import type { Types } from 'mongoose';
import request from 'supertest';
import { browserHeaders } from './app';
import { addMembership, createRole, createUser } from './fixtures';
import { loginToDashboard, sessionCookie } from './session';

let users = 0;

/**
 * A new user whose only membership, in `organizationId`, has a role granting `permissions`, signed
 * in to the dashboard: requests to `/api/*` as that user.
 */
export async function dashboardUser(
  app: Express,
  organizationId: Types.ObjectId,
  permissions: string[],
) {
  const email = `user${++users}@example.com`;
  const userId = await createUser(email);
  await addMembership(userId, organizationId, await createRole(organizationId, email, permissions));
  const cookie = sessionCookie(await loginToDashboard(app, email));
  const as = (req: request.Test) => req.set(browserHeaders).set('Cookie', cookie);
  return {
    userId: String(userId),
    get: (path: string) => as(request(app).get(`/api${path}`)),
    post: (path: string, body?: object) => as(request(app).post(`/api${path}`)).send(body),
    put: (path: string, body: object) => as(request(app).put(`/api${path}`)).send(body),
    patch: (path: string, body: object) => as(request(app).patch(`/api${path}`)).send(body),
    delete: (path: string) => as(request(app).delete(`/api${path}`)),
  };
}

export type DashboardUser = Awaited<ReturnType<typeof dashboardUser>>;
