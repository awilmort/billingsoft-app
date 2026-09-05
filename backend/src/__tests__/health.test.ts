import request from 'supertest';

import { createApp } from '../app';

describe('GET /api/health', () => {
  const app = createApp();

  it('returns ok status with service metadata', async () => {
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      service: 'billingsoft-backend',
    });
    expect(typeof res.body.timestamp).toBe('string');
  });
});

describe('unknown routes', () => {
  const app = createApp();

  it('returns 404', async () => {
    const res = await request(app).get('/api/does-not-exist');

    expect(res.status).toBe(404);
  });
});
