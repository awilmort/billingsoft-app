import { z } from 'zod';
import { ecfEmailSchema, ecfTextSchema } from './ecf';
import { blankToAbsent } from './forms';
import { rncSchema } from './platform';

/**
 * Contracts of the Organization's customers, `/api/customers` (implementation plans 6.1, 8.1): who
 * it invoices. Each field is what DGII admits for the buyer of an e-CF (`Comprador`), so a customer
 * can always be written into one.
 */

/** `POST /api/customers`, and `PUT /api/customers/:id`, which replaces its details whole. */
export const customerRequestSchema = z
  .object({
    /** `RazonSocialComprador`: as the RNC registry has it. */
    name: ecfTextSchema(150, 'Ingrese el nombre o la razón social.'),
    /** Absent for a consumer without one, or a foreigner; a credit-fiscal invoice (31) requires it. */
    rnc: blankToAbsent(rncSchema),
    /** A foreigner's identification (`IdentificadorExtranjero`), instead of an RNC. */
    foreignId: blankToAbsent(ecfTextSchema(20, 'Ingrese la identificación.')),
    email: blankToAbsent(ecfEmailSchema),
    address: blankToAbsent(ecfTextSchema(100, 'Ingrese la dirección.')),
  })
  .refine((customer) => !(customer.rnc && customer.foreignId), {
    path: ['foreignId'],
    message:
      'Un cliente se identifica con un RNC o con una identificación extranjera, no con ambos.',
  });
export type CustomerRequest = z.input<typeof customerRequestSchema>;

/** `PATCH /api/customers/:id` — deactivates a customer, or reactivates it. */
export const customerStatusRequestSchema = z.object({ isActive: z.boolean() });
export type CustomerStatusRequest = z.infer<typeof customerStatusRequestSchema>;

export const customerSchema = z.object({
  id: z.string(),
  name: z.string(),
  rnc: z.string().optional(),
  foreignId: z.string().optional(),
  email: z.string().optional(),
  address: z.string().optional(),
  /** An inactive customer is kept, with its documents, but nothing new is issued to it. */
  isActive: z.boolean(),
});
export type Customer = z.infer<typeof customerSchema>;

/** Which customers a list shows: the active ones, the inactive ones, or (absent) all. */
export const CUSTOMER_STATUSES = ['active', 'inactive'] as const;
export const customerStatusSchema = z.enum(CUSTOMER_STATUSES);
export type CustomerStatus = z.infer<typeof customerStatusSchema>;

/** `GET /api/customers?page=&status=&q=` — by name; `q` matches the name, RNC, ID or e-mail. */
export const customerListResponseSchema = z.object({
  customers: z.array(customerSchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});
export type CustomerListResponse = z.infer<typeof customerListResponseSchema>;

/** `POST /api/customers` (201), `GET`/`PUT`/`PATCH /api/customers/:id`. */
export const customerResponseSchema = z.object({ customer: customerSchema });
export type CustomerResponse = z.infer<typeof customerResponseSchema>;
