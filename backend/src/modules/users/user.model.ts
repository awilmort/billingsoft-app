import { canonicalEmail } from '@billingsoft/shared';
import { model, Schema, type InferSchemaType } from 'mongoose';
import { lockoutFields } from '../auth/lockout';
import { twoFactorFields } from '../auth/twoFactor';

/**
 * A person who signs in to the dashboard. A global identity, not owned by any Organization: access
 * comes from `OrganizationMembership` (BILLINGSOFT_ARCHITECTURE.md §5.1).
 */
const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    /**
     * `email` reduced to what every alias of its mailbox shares (`a.b+x@gmail.com` → `ab@gmail.com`),
     * so one person cannot hold several accounts through aliases. Set from `email` on every save;
     * absent only on accounts that predate it (scripts/backfill-email-canonical.ts).
     */
    emailCanonical: { type: String, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    /** argon2id. Absent until the user sets a password (provisioned users are emailed a link). */
    passwordHash: { type: String, select: false },
    emailVerifiedAt: { type: Date, default: null },
    /** Deactivated users cannot sign in, and their open sessions stop working on the next request. */
    isActive: { type: Boolean, required: true, default: true },
    ...lockoutFields,
    ...twoFactorFields,
  },
  { timestamps: true },
);

userSchema.pre('validate', function setCanonicalEmail() {
  if (this.email) this.emailCanonical = canonicalEmail(this.email);
});
// Partial: an account that predates the field has none yet, and must not collide with the others.
userSchema.index(
  { emailCanonical: 1 },
  { unique: true, partialFilterExpression: { emailCanonical: { $type: 'string' } } },
);

export type UserAttributes = InferSchemaType<typeof userSchema>;

export const User = model('User', userSchema);
