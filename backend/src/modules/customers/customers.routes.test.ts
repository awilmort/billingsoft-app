import {
  apiErrorBodySchema,
  customerListResponseSchema,
  customerResponseSchema,
} from '@billingsoft/shared';
import type { Express } from 'express';
import type { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp } from '../../../test/app';
import { dashboardUser, type DashboardUser } from '../../../test/dashboard';
import { useTestDatabase } from '../../../test/database';
import { createOrganization } from '../../../test/fixtures';
import { CUSTOMERS_PAGE_SIZE } from './customers.routes';

useTestDatabase();

const HOTEL = {
  name: 'Hotel Ejemplo, S.A.',
  rnc: '101000002',
  email: 'cuentas@hotel.example',
  address: 'Calle El Conde 1, Santo Domingo',
};

let app: Express;
let organizationId: Types.ObjectId;
let manager: DashboardUser;

beforeEach(async () => {
  ({ app } = buildTestApp());
  organizationId = await createOrganization('131000001');
  manager = await dashboardUser(app, organizationId, ['billing.customers.manage']);
});

const create = (body: object, user = manager) => user.post('/customers', body);
const createdId = async (body: object) =>
  customerResponseSchema.parse((await create(body)).body).customer.id;

/** The names the list answers for `query`. */
async function listed(query = '', user = manager) {
  const res = await user.get(`/customers${query}`);
  expect(res.status).toBe(200);
  return customerListResponseSchema.parse(res.body).customers.map((customer) => customer.name);
}

describe('/api/customers', () => {
  it('creates a customer, active, and answers it', async () => {
    const res = await create(HOTEL);

    expect(res.status).toBe(201);
    expect(customerResponseSchema.parse(res.body).customer).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{24}$/) as string,
      ...HOTEL,
      isActive: true,
    });
  });

  it('creates a foreign customer, identified instead of an RNC', async () => {
    const res = await create({ name: 'Acme Inc.', foreignId: 'P1234567' });

    expect(customerResponseSchema.parse(res.body).customer).toMatchObject({
      name: 'Acme Inc.',
      foreignId: 'P1234567',
    });
    expect((await create({ name: 'X', rnc: '101000009', foreignId: 'P1' })).status).toBe(400);
  });

  it('lists the customers by name, a page at a time, and reads one', async () => {
    await create({ name: 'Zeta, S.R.L.' });
    const id = await createdId(HOTEL);

    const list = customerListResponseSchema.parse((await manager.get('/customers')).body);
    expect(list).toMatchObject({ page: 1, pageSize: CUSTOMERS_PAGE_SIZE, total: 2 });
    expect(list.customers.map((customer) => customer.name)).toEqual([
      'Hotel Ejemplo, S.A.',
      'Zeta, S.R.L.',
    ]);
    const one = await manager.get(`/customers/${id}`);
    expect(customerResponseSchema.parse(one.body).customer.rnc).toBe('101000002');
  });

  it('pages through many customers', async () => {
    for (let i = 0; i < CUSTOMERS_PAGE_SIZE + 2; i++) {
      await create({ name: `Cliente ${String(i).padStart(2, '0')}` });
    }

    const second = customerListResponseSchema.parse((await manager.get('/customers?page=2')).body);

    expect(second.total).toBe(CUSTOMERS_PAGE_SIZE + 2);
    expect(second.customers.map((customer) => customer.name)).toEqual(['Cliente 25', 'Cliente 26']);
  });

  it.each([
    ['part of the name, in any case', '?q=ejemplo', ['Hotel Ejemplo, S.A.']],
    ['the RNC', '?q=10100000', ['Hotel Ejemplo, S.A.']],
    ['the foreign ID', '?q=p123', ['Acme Inc.']],
    ['the e-mail', '?q=cuentas@', ['Hotel Ejemplo, S.A.']],
    ['text taken literally', '?q=S.A.', ['Hotel Ejemplo, S.A.']],
    ['nothing', '?q=posada', []],
    ['the active ones', '?status=active', ['Acme Inc.', 'Hotel Ejemplo, S.A.']],
    ['the inactive ones', '?status=inactive', ['Zeta, S.R.L.']],
    ['the inactive ones by name', '?status=inactive&q=zeta', ['Zeta, S.R.L.']],
  ])('searches %s', async (_case, query, names) => {
    await create(HOTEL);
    await create({ name: 'Acme Inc.', foreignId: 'P1234567' });
    await manager.patch(`/customers/${await createdId({ name: 'Zeta, S.R.L.' })}`, {
      isActive: false,
    });

    expect(await listed(query)).toEqual(names);
  });

  it('replaces a customer’s details whole: a field left out is removed', async () => {
    const id = await createdId(HOTEL);

    const res = await manager.put(`/customers/${id}`, { name: 'Hotel Ejemplo, S.R.L.', rnc: '' });

    expect(customerResponseSchema.parse(res.body).customer).toEqual({
      id,
      name: 'Hotel Ejemplo, S.R.L.',
      isActive: true,
    });
  });

  it('deactivates a customer and reactivates it, its details untouched', async () => {
    const id = await createdId(HOTEL);

    const off = await manager.patch(`/customers/${id}`, { isActive: false });
    expect(customerResponseSchema.parse(off.body).customer).toEqual({
      id,
      ...HOTEL,
      isActive: false,
    });
    // Correcting an inactive customer keeps it inactive.
    await manager.put(`/customers/${id}`, { ...HOTEL, email: 'otra@hotel.example' });
    expect(
      customerResponseSchema.parse((await manager.get(`/customers/${id}`)).body).customer,
    ).toMatchObject({ email: 'otra@hotel.example', isActive: false });

    const on = await manager.patch(`/customers/${id}`, { isActive: true });
    expect(customerResponseSchema.parse(on.body).customer.isActive).toBe(true);
    expect((await manager.patch(`/customers/${id}`, { isActive: 'no' })).status).toBe(400);
  });

  it('refuses a second customer with the same RNC, even inactive, but not in another Organization', async () => {
    await manager.patch(`/customers/${await createdId(HOTEL)}`, { isActive: false });

    const res = await create({ name: 'Otro', rnc: HOTEL.rnc });

    expect(res.status).toBe(409);
    expect(apiErrorBodySchema.parse(res.body).error.fields).toEqual({
      rnc: 'Ya existe un cliente con ese RNC (búsquelo también entre los inactivos).',
    });
    const other = await dashboardUser(app, await createOrganization('131000002'), [
      'billing.customers.manage',
    ]);
    expect((await create(HOTEL, other)).status).toBe(201);
  });

  it('validates what DGII will be given', async () => {
    const res = await create({ name: ' ', email: 'ana@localhost' });

    expect(res.status).toBe(400);
    expect(Object.keys(apiErrorBodySchema.parse(res.body).error.fields!)).toEqual([
      'name',
      'email',
    ]);
  });

  it('lets whoever issues or views documents read customers, but not change them', async () => {
    const id = await createdId(HOTEL);

    for (const permission of ['billing.invoices.manage', 'billing.invoices.view']) {
      const reader = await dashboardUser(app, organizationId, [permission]);
      expect((await reader.get('/customers')).status, permission).toBe(200);
      expect((await reader.get(`/customers/${id}`)).status, permission).toBe(200);
      expect((await create(HOTEL, reader)).status, permission).toBe(403);
      expect((await reader.put(`/customers/${id}`, HOTEL)).status, permission).toBe(403);
      expect((await reader.patch(`/customers/${id}`, { isActive: false })).status, permission).toBe(
        403,
      );
    }
  });

  it('is closed to a role without any of those permissions', async () => {
    const inbox = await dashboardUser(app, organizationId, ['billing.received.view']);

    expect((await inbox.get('/customers')).status).toBe(403);
  });

  it('never shows or changes another Organization’s customer: 404, as if unknown', async () => {
    const id = await createdId(HOTEL);
    const other = await dashboardUser(app, await createOrganization('131000002'), [
      'billing.customers.manage',
    ]);

    expect((await other.get(`/customers/${id}`)).status).toBe(404);
    expect((await other.put(`/customers/${id}`, { name: 'Robado' })).status).toBe(404);
    expect((await other.patch(`/customers/${id}`, { isActive: false })).status).toBe(404);
    expect(await listed('', other)).toEqual([]);
    expect(await listed('?q=Hotel', other)).toEqual([]);
    expect((await other.get('/customers/no-es-un-id')).status).toBe(404);
    expect(
      customerResponseSchema.parse((await manager.get(`/customers/${id}`)).body).customer,
    ).toMatchObject({ name: HOTEL.name, isActive: true });
  });
});
