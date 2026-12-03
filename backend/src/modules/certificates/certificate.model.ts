import { model, Schema, type InferSchemaType } from 'mongoose';
import { tenantScopedPlugin, type TenantOwned } from '../../tenancy/tenantScopedPlugin';

export const CERTIFICATE_STATUSES = ['active', 'superseded'] as const;

/** The private key under envelope encryption (keyEnvelope.ts): never stored any other way. */
const privateKeyEnvelopeSchema = new Schema(
  {
    masterKeyId: { type: String, required: true },
    wrappedDataKey: { type: Buffer, required: true },
    iv: { type: Buffer, required: true },
    tag: { type: Buffer, required: true },
    ciphertext: { type: Buffer, required: true },
  },
  { _id: false },
);

/**
 * An Organization's signing certificate (BILLINGSOFT_ARCHITECTURE.md §4.3, §4.4): the X.509
 * certificate and its metadata in the clear, the private key only under envelope encryption. The
 * uploaded P12 file and its password are never stored.
 *
 * At most one is `active` per Organization. Uploading another supersedes it, and a superseded
 * certificate's private key is deleted: it keeps its metadata for the record, but can never sign
 * again. Read and written only by the custody service (certificateCustody.ts).
 */
const certificateSchema = new Schema(
  {
    status: { type: String, enum: CERTIFICATE_STATUSES, required: true, default: 'active' },
    /** The certificate itself, DER, exactly as issued: XML signatures embed it. */
    certificateDer: { type: Buffer, required: true },
    subject: { type: String, required: true },
    issuer: { type: String, required: true },
    serialNumber: { type: String, required: true },
    /** SHA-256 of the DER, lowercase hex: how the certificate is told apart from others. */
    thumbprintSha256: { type: String, required: true, match: /^[0-9a-f]{64}$/ },
    validFrom: { type: Date, required: true },
    validTo: { type: Date, required: true },
    /**
     * Required while active, removed when superseded. Never loaded unless a query asks for it
     * (`select('+privateKey')`), so no other read can carry it along by accident.
     */
    privateKey: {
      type: privateKeyEnvelopeSchema,
      select: false,
      required(this: { status: string }) {
        return this.status === 'active';
      },
    },
    /** Who uploaded it, as an actor: `user:<id>` or `apiClient:<id>` (lib/actor.ts). */
    uploadedBy: { type: String, required: true },
    supersededAt: { type: Date },
    /**
     * The expiry warning last e-mailed, as its threshold in days before expiry (60, 30… 0 when it
     * expired): each is sent once per certificate (expiryWarnings.ts).
     */
    warnedAtDays: { type: Number },
  },
  { timestamps: true },
);

certificateSchema.plugin(tenantScopedPlugin);
// One active certificate per Organization, enforced by the database rather than by care.
certificateSchema.index(
  { organizationId: 1 },
  // Named: the plugin's own `{ organizationId: 1 }` index already holds the default name.
  { name: 'one_active_certificate', unique: true, partialFilterExpression: { status: 'active' } },
);

export type CertificateAttributes = InferSchemaType<typeof certificateSchema> & TenantOwned;

export const Certificate = model<CertificateAttributes>('Certificate', certificateSchema);
