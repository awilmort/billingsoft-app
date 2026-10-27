import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { CLIENT_IP_HEADER, EDGE_SECRET_HEADER, requireEdgeSecret } from './edge';

const SECRET = 'a-shared-secret-of-at-least-32-characters';

const app = express();
app.use(requireEdgeSecret(SECRET));
app.get('/ip', (req, res) => {
  res.json({ clientIp: req.clientIp });
});
app.use(
  (_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(403).end();
  },
);

const call = (headers: Record<string, string>) => request(app).get('/ip').set(headers);

describe('requireEdgeSecret', () => {
  it('refuses a missing, wrong or near-miss secret', async () => {
    expect((await call({})).status).toBe(403);
    expect((await call({ [EDGE_SECRET_HEADER]: 'wrong' })).status).toBe(403);
    expect((await call({ [EDGE_SECRET_HEADER]: `${SECRET}x` })).status).toBe(403);
    expect((await call({ [EDGE_SECRET_HEADER]: SECRET.slice(0, -1) })).status).toBe(403);
  });

  it('uses the client IP the frontend forwarded', async () => {
    const res = await call({ [EDGE_SECRET_HEADER]: SECRET, [CLIENT_IP_HEADER]: '203.0.113.9' });
    expect(res.body).toEqual({ clientIp: '203.0.113.9' });

    const v6 = await call({ [EDGE_SECRET_HEADER]: SECRET, [CLIENT_IP_HEADER]: '2001:db8::1' });
    expect(v6.body).toEqual({ clientIp: '2001:db8::1' });
  });

  it('falls back to the socket address when the forwarded IP is missing or malformed', async () => {
    const missing = await call({ [EDGE_SECRET_HEADER]: SECRET });
    const malformed = await call({
      [EDGE_SECRET_HEADER]: SECRET,
      [CLIENT_IP_HEADER]: '203.0.113.9, 10.0.0.1',
    });

    for (const res of [missing, malformed]) {
      expect((res.body as { clientIp: string }).clientIp).toMatch(/127\.0\.0\.1|::1/);
    }
  });
});
