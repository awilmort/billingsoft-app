import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';

/**
 * Someone the Organization invoices (implementation plans 6.1, 8.1): the buyer an issued e-CF names
 * (`Comprador`). Issuing copies these fields into the document, so changing a customer never
 * changes a document already issued. Never deleted, since documents name it: deactivated instead.
 */
const customerSchema = new Schema(
  {
    /** `RazonSocialComprador`: as the RNC registry has it. */
    name: { type: String, required: true, trim: true, maxlength: 150 },
    /** 9 digits for a company, 11 for a person's cédula; absent for a consumer without one. */
    rnc: { type: String, match: /^(\d{9}|\d{11})$/ },
    /** A foreigner's identification (`IdentificadorExtranjero`), instead of an RNC. */
    foreignId: { type: String, trim: true, maxlength: 20 },
    email: { type: String, trim: true, maxlength: 80 },
    address: { type: String, trim: true, maxlength: 100 },
    /** Nothing new is issued to an inactive customer. */
    isActive: { type: Boolean, required: true, default: true },
  },
  { timestamps: true },
);

customerSchema.plugin(tenantScopedPlugin);
// One customer per RNC in an Organization; customers without one are told apart by name.
customerSchema.index(
  { organizationId: 1, rnc: 1 },
  { unique: true, partialFilterExpression: { rnc: { $type: 'string' } } },
);
customerSchema.index({ organizationId: 1, name: 1 });

export type CustomerAttributes = InferSchemaType<typeof customerSchema> & TenantOwned;

export const Customer = model<CustomerAttributes>('Customer', customerSchema);
