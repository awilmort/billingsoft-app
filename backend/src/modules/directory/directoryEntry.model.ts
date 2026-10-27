import { DGII_ENVIRONMENTS } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * The DirectoryCache (BILLINGSOFT_ARCHITECTURE.md §4.3): BillingSoft's copy of DGII's directory of
 * electronic issuers, one entry per issuer and DGII environment, with the URLs other issuers' e-CF
 * and commercial approvals are sent to. Global, not tenant-owned: it is DGII's public directory,
 * the same for every Organization (§5.1.1). Refreshed on a schedule (directory.service.ts).
 */
const directoryEntrySchema = new Schema({
  environment: { type: String, enum: DGII_ENVIRONMENTS, required: true },
  rnc: { type: String, required: true, match: /^(\d{9}|\d{11})$/ },
  name: { type: String, required: true },
  receptionUrl: { type: String },
  approvalUrl: { type: String },
  /** The issuer's optional authentication service. */
  authenticationUrl: { type: String },
  /** When DGII last listed it: entries DGII no longer lists are removed by the next refresh. */
  refreshedAt: { type: Date, required: true },
});

directoryEntrySchema.index({ environment: 1, rnc: 1 }, { unique: true });
directoryEntrySchema.index({ environment: 1, refreshedAt: 1 });

export type DirectoryEntryAttributes = InferSchemaType<typeof directoryEntrySchema>;

export const DirectoryEntry = model('DirectoryEntry', directoryEntrySchema);
