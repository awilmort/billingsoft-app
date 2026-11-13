import { issueDocumentResponseSchema } from '@billingsoft/shared';
import { Types } from 'mongoose';
import { EcfDocument } from '../src/modules/documents/ecfDocument.model';
import { runWithTenant } from '../src/tenancy/tenantContext';
import type { DashboardUser } from './dashboard';

/**
 * A document to copy from, issued through an Organization's admin, then marked as a
 * production one. Only what is issued to production counts as a transaction, and these test
 * Organizations are not production issuers (that needs DGII's certification), so the stored
 * document is marked instead.
 */
export async function productionTemplate(
  admin: DashboardUser,
  customerId: string,
): Promise<string> {
  const issued = await admin.post('/invoices', {
    type: '31',
    customerId,
    incomeType: '01',
    payment: { type: 'cash' },
    lines: [{ name: 'Servicio', kind: 'service', quantity: '1', unitPrice: '100', tax: 'itbis18' }],
  });
  const { id } = issueDocumentResponseSchema.parse(issued.body).document;
  await EcfDocument.collection.updateOne(
    { _id: new Types.ObjectId(id) },
    { $set: { environment: 'ecf' } },
  );
  return id;
}

let seeded = 0;

/**
 * `count` documents of Organization `target`, copies of the `template` document of `source`, issued
 * on the day of the template unless `fields` says otherwise (`issuedOn`, `environment`…).
 */
export async function seedTransactions(
  source: Types.ObjectId,
  template: string,
  target: Types.ObjectId,
  count: number,
  fields: Record<string, unknown> = {},
): Promise<void> {
  if (count === 0) return;
  const original = await runWithTenant(source, () => EcfDocument.findById(template).lean());
  const { _id, organizationId, ...copy } = original!;
  void _id;
  void organizationId;
  await runWithTenant(target, () =>
    EcfDocument.insertMany(
      Array.from({ length: count }, () => ({
        ...copy,
        encf: `E31${String(7_000_000_000 + ++seeded)}`,
        ...fields,
      })),
    ),
  );
}
