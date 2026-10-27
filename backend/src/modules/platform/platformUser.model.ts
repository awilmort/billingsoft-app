import { model, Schema, type InferSchemaType } from 'mongoose';
import { lockoutFields } from '../auth/lockout';
import { twoFactorFields } from '../auth/twoFactor';

/**
 * A BillingSoft operator of the admin console (BILLINGSOFT_ARCHITECTURE.md §5.4). A separate
 * collection from `User`, not a flag on it: nothing a user can change about their own record is
 * one field away from cross-Organization access. Two-step verification (TOTP) is optional, as for
 * users (auth/twoFactor.ts).
 */
const platformUserSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    /** argon2id. */
    passwordHash: { type: String, required: true, select: false },
    isActive: { type: Boolean, required: true, default: true },
    /**
     * Set only on the first operator, created by the one-time bootstrap (platformBootstrap.ts). The
     * partial unique index lets at most one operator ever carry it, so two simultaneous bootstraps
     * cannot both succeed.
     */
    isBootstrap: { type: Boolean },
    ...lockoutFields,
    ...twoFactorFields,
  },
  { timestamps: true },
);

platformUserSchema.index(
  { isBootstrap: 1 },
  { unique: true, partialFilterExpression: { isBootstrap: true } },
);

export type PlatformUserAttributes = InferSchemaType<typeof platformUserSchema>;

export const PlatformUser = model('PlatformUser', platformUserSchema);
