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

export type UserAttributes = InferSchemaType<typeof userSchema>;

export const User = model('User', userSchema);
