import { apiErrorBodySchema } from '@billingsoft/shared';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import {
  browserHeaders,
  buildTestApp,
  marketingHeaders,
  TEST_CONTACT_INBOX,
} from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { CLIENT_IP_HEADER, EDGE_SECRET_HEADER } from '../../middleware/edge';
import { ContactRequest } from './contactRequest.model';

useTestDatabase();

const REQUEST = {
  name: 'Ana Pérez',
  email: 'ana@hotel.example',
  company: 'Hotel Ejemplo SRL',
  message: 'Quisiéramos una demostración para nuestras tres propiedades.',
  locale: 'es',
};

const submit = (app: ReturnType<typeof buildTestApp>['app'], body: object, ip = '203.0.113.20') =>
  request(app).post('/api/contact').set(marketingHeaders).set(CLIENT_IP_HEADER, ip).send(body);

describe('POST /api/contact', () => {
  it('stores the request and notifies BillingSoft, replying straight to the visitor', async () => {
    const { app, outbox } = buildTestApp();

    const res = await submit(app, REQUEST);

    expect(res.status).toBe(204);
    const stored = await ContactRequest.find();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ ...REQUEST, phone: undefined });
    await vi.waitFor(() => expect(outbox.messages).toHaveLength(1));
    expect(outbox.messages[0]).toMatchObject({
      to: TEST_CONTACT_INBOX,
      replyTo: 'ana@hotel.example',
      subject: 'Solicitud de contacto: Hotel Ejemplo SRL',
    });
    expect(outbox.messages[0]!.text).toContain(REQUEST.message);
  });

  it('keeps the request when the notification cannot be delivered', async () => {
    const { app } = buildTestApp({
      emailSender: { send: () => Promise.reject(new Error('provider down')) },
    });

    expect((await submit(app, REQUEST)).status).toBe(204);
    expect(await ContactRequest.countDocuments()).toBe(1);
  });

  it('validates the request and stores nothing invalid', async () => {
    const { app, outbox } = buildTestApp();

    const res = await submit(app, { ...REQUEST, email: 'no', message: 'hola' });

    expect(res.status).toBe(400);
    expect(Object.keys(apiErrorBodySchema.parse(res.body).error.fields!).sort()).toEqual([
      'email',
      'message',
    ]);
    expect(await ContactRequest.countDocuments()).toBe(0);
    expect(outbox.messages).toHaveLength(0);
  });

  it('rate-limits a burst of submissions from one client, not from others', async () => {
    const { app } = buildTestApp();

    for (let i = 0; i < 5; i++) expect((await submit(app, REQUEST)).status).toBe(204);
    const limited = await submit(app, REQUEST);

    expect(limited.status).toBe(429);
    expect(apiErrorBodySchema.parse(limited.body).error.code).toBe('RATE_LIMITED');
    expect((await submit(app, REQUEST, '203.0.113.21')).status).toBe(204);
    expect(await ContactRequest.countDocuments()).toBe(6);
  });

  it('counts invalid submissions toward the limit too', async () => {
    const { app } = buildTestApp();

    for (let i = 0; i < 5; i++) await submit(app, { name: '' });

    expect((await submit(app, REQUEST)).status).toBe(429);
  });

  it("accepts submissions only from the marketing site's origin", async () => {
    const { app } = buildTestApp();

    const fromDashboard = await request(app).post('/api/contact').set(browserHeaders).send(REQUEST);
    const direct = await request(app)
      .post('/api/contact')
      .set({ ...marketingHeaders, [EDGE_SECRET_HEADER]: 'not-the-secret' })
      .send(REQUEST);

    expect(fromDashboard.status).toBe(403);
    expect(direct.status).toBe(403);
    expect(await ContactRequest.countDocuments()).toBe(0);
  });

  it('serves nothing else under /api/contact', async () => {
    const { app } = buildTestApp();

    expect((await request(app).get('/api/contact').set(marketingHeaders)).status).toBe(404);
  });
});
