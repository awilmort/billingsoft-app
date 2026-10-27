import { apiErrorBodySchema, healthResponseSchema } from '@billingsoft/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { browserHeaders, buildTestApp } from '../test/app';

function appWithMongo(up: boolean) {
  return buildTestApp({ pingMongo: () => Promise.resolve(up) }).app;
}

describe('GET /api/health', () => {
  it('answers 200 with the DGII environment when MongoDB is up', async () => {
    const res = await request(appWithMongo(true)).get('/api/health');

    expect(res.status).toBe(200);
    expect(healthResponseSchema.parse(res.body)).toEqual({
      status: 'ok',
      mongo: 'up',
      dgiiEnvironment: 'testecf',
    });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('answers 503 with the same shape when MongoDB is down', async () => {
    const res = await request(appWithMongo(false)).get('/api/health');

    expect(res.status).toBe(503);
    expect(healthResponseSchema.parse(res.body)).toEqual({
      status: 'degraded',
      mongo: 'down',
      dgiiEnvironment: 'testecf',
    });
  });
});

describe('unknown routes', () => {
  it.each([
    ['inside the browser API', '/api/does-not-exist'],
    ['outside it', '/does-not-exist'],
  ])('answer 404 with the shared error body %s', async (_where, path) => {
    const res = await request(appWithMongo(true)).get(path).set(browserHeaders);

    expect(res.status).toBe(404);
    expect(apiErrorBodySchema.parse(res.body).error.code).toBe('NOT_FOUND');
  });
});

describe('unexpected errors', () => {
  it('answer a generic 500 that does not leak the original message', async () => {
    const { app } = buildTestApp({
      pingMongo: () => Promise.reject(new Error('driver exploded: connection string mongodb://x')),
    });

    const res = await request(app).get('/api/health');

    expect(res.status).toBe(500);
    expect(apiErrorBodySchema.parse(res.body).error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('driver exploded');
  });
});

describe('security headers', () => {
  it('are set by helmet, and the framework is not advertised', async () => {
    const res = await request(appWithMongo(true)).get('/api/health');

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
