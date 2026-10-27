import {
  customerRequestSchema,
  customerStatusRequestSchema,
  customerStatusSchema,
  type Customer as CustomerBody,
  type CustomerListResponse,
  type CustomerResponse,
  type CustomerStatusRequest,
} from '@billingsoft/shared';
import { Router } from 'express';
import { mongo, Types, type HydratedDocument } from 'mongoose';
import { z } from 'zod';
import { AppError } from '../../lib/errors';
import { pageSchema, pageWindow } from '../../lib/pagination';
import { containsPattern } from '../../lib/search';
import { validateBody } from '../../middleware/validate';
import { requirePermission } from '../roles/permissions';
import { Customer, type CustomerAttributes } from './customer.model';

export const CUSTOMERS_PAGE_SIZE = 25;

const DUPLICATE_RNC = 'Ya existe un cliente con ese RNC (búsquelo también entre los inactivos).';

type CustomerInput = z.output<typeof customerRequestSchema>;

export function toCustomerBody(customer: HydratedDocument<CustomerAttributes>): CustomerBody {
  return {
    id: String(customer._id),
    name: customer.name,
    rnc: customer.rnc ?? undefined,
    foreignId: customer.foreignId ?? undefined,
    email: customer.email ?? undefined,
    address: customer.address ?? undefined,
    isActive: customer.isActive,
  };
}

/** The current tenant's customer `id`; 404 for a malformed id exactly as for an unknown one. */
export async function findCustomer(id: string): Promise<HydratedDocument<CustomerAttributes>> {
  const customer = Types.ObjectId.isValid(id) ? await Customer.findById(id) : null;
  if (!customer) throw new AppError(404, 'NOT_FOUND', 'Cliente no encontrado.');
  return customer;
}

function isDuplicateRnc(err: unknown): boolean {
  return (
    err instanceof mongo.MongoServerError &&
    err.code === 11000 &&
    'rnc' in ((err.keyPattern as Record<string, unknown> | undefined) ?? {})
  );
}

/** Saves `customer`, answering 409 when another customer of the Organization has its RNC. */
async function save(customer: HydratedDocument<CustomerAttributes>) {
  try {
    return await customer.save();
  } catch (err) {
    if (isDuplicateRnc(err)) {
      throw new AppError(409, 'CONFLICT', DUPLICATE_RNC, { rnc: DUPLICATE_RNC });
    }
    throw err;
  }
}

const listQuerySchema = z.object({
  page: pageSchema,
  status: customerStatusSchema.optional().catch(undefined),
  /** Matches the name, RNC, foreign ID or e-mail. */
  q: z.string().trim().max(100).optional().catch(undefined),
});

/** The filter of the list's query: its status and its search text. */
function listFilter({ status, q }: z.infer<typeof listQuerySchema>) {
  const conditions: Record<string, unknown>[] = [];
  if (status) conditions.push({ isActive: status === 'active' });
  if (q) {
    const pattern = containsPattern(q);
    conditions.push({
      $or: [{ name: pattern }, { rnc: pattern }, { foreignId: pattern }, { email: pattern }],
    });
  }
  return conditions.length > 0 ? { $and: conditions } : {};
}

/**
 * `/api/customers`: the Organization's customers (implementation plans 6.1, 8.1). Mounted behind
 * `tenantFromSession`. Reading them is open to whoever manages customers, issues documents (who
 * picks one for each) or views them (who filters by one); changing them needs
 * `billing.customers.manage`. There is no delete: a customer is corrected, or deactivated.
 */
export function customersRouter(): Router {
  const router = Router();
  const canRead = requirePermission(
    'billing.customers.manage',
    'billing.invoices.manage',
    'billing.invoices.view',
  );
  const canManage = requirePermission('billing.customers.manage');

  router.get('/', canRead, async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    const filter = listFilter(query);
    const { skip, limit } = pageWindow(query.page, CUSTOMERS_PAGE_SIZE);
    const [customers, total] = await Promise.all([
      Customer.find(filter).sort({ name: 1, _id: 1 }).skip(skip).limit(limit),
      Customer.countDocuments(filter),
    ]);
    const body: CustomerListResponse = {
      customers: customers.map(toCustomerBody),
      page: query.page,
      pageSize: CUSTOMERS_PAGE_SIZE,
      total,
    };
    res.json(body);
  });

  router.get('/:id', canRead, async (req, res) => {
    const body: CustomerResponse = {
      customer: toCustomerBody(await findCustomer(String(req.params.id))),
    };
    res.json(body);
  });

  router.post('/', canManage, validateBody(customerRequestSchema), async (req, res) => {
    const customer = await save(new Customer(req.body as CustomerInput));
    const body: CustomerResponse = { customer: toCustomerBody(customer) };
    res.status(201).json(body);
  });

  router.put('/:id', canManage, validateBody(customerRequestSchema), async (req, res) => {
    const customer = await findCustomer(String(req.params.id));
    const { name, rnc, foreignId, email, address } = req.body as CustomerInput;
    // A field left out is removed: the request replaces the customer's details whole.
    customer.set({ name, rnc, foreignId, email, address });
    const body: CustomerResponse = { customer: toCustomerBody(await save(customer)) };
    res.json(body);
  });

  router.patch('/:id', canManage, validateBody(customerStatusRequestSchema), async (req, res) => {
    const customer = await findCustomer(String(req.params.id));
    customer.isActive = (req.body as CustomerStatusRequest).isActive;
    const body: CustomerResponse = { customer: toCustomerBody(await customer.save()) };
    res.json(body);
  });

  return router;
}
