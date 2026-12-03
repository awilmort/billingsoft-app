import { EMBED_COMPONENTS, EMBED_USER_ROLES } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * A session of the embeddable certification component (BILLINGSOFT_ARCHITECTURE.md §6.5). Created
 * by software's server with its API key for one Organization (a customer, or the software itself),
 * it carries a one-time secret that the browser trades for a short-lived token. Only hashes of
 * both are stored. Global, not tenant-scoped: it is looked up by its secret or token before any
 * tenant context exists, and that lookup is what establishes it.
 */
const embedSessionSchema = new Schema(
  {
    /** The Organization the component acts for. */
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    /** The API key that created the session: what the component's actions are recorded under. */
    apiClientId: { type: Schema.Types.ObjectId, ref: 'ApiClient', required: true },
    /** `hashToken` of the one-time secret in the session's URL. */
    secretHash: { type: String, required: true, unique: true },
    /** The only page that may frame the component, and receive its messages. */
    origin: { type: String },
    /** Where a component opened as a page of its own sends the person back. */
    returnUrl: { type: String },
    components: { type: [{ type: String, enum: EMBED_COMPONENTS }], required: true },
    accentColor: { type: String },
    /** Who is using it, as the software told us: for the Organization's audit trail. */
    user: {
      type: new Schema(
        {
          name: { type: String, required: true },
          email: { type: String },
          role: { type: String, enum: EMBED_USER_ROLES, required: true },
        },
        { _id: false },
      ),
    },
    /** The secret works until then, once. */
    exchangeExpiresAt: { type: Date, required: true },
    exchangedAt: { type: Date },
    /** `hashToken` of the token the secret was traded for. */
    tokenHash: { type: String, unique: true, sparse: true },
    /** The token works until a quiet moment passes: pushed back whenever it is used… */
    tokenExpiresAt: { type: Date },
    /** …but never past this. */
    tokenLastsUntil: { type: Date },
    /** The record is deleted at this time: nothing in it is needed after the session is over. */
    purgeAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
    tokenTouchedAt: { type: Date },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export type EmbedSessionAttributes = InferSchemaType<typeof embedSessionSchema>;

export const EmbedSession = model('EmbedSession', embedSessionSchema);
