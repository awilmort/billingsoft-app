import { model, Schema, type InferSchemaType } from 'mongoose';

export const AUTH_TOKEN_PURPOSES = [
  'password_reset',
  'email_verification',
  'account_setup',
] as const;

export type AuthTokenPurpose = (typeof AUTH_TOKEN_PURPOSES)[number];

/**
 * A single-use token sent by email (password reset, email verification, a provisioned user's
 * first password). Only its SHA-256 is
 * stored. Global: belongs to a User, not an Organization. MongoDB deletes it once expired.
 */
const authTokenSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    purpose: { type: String, enum: AUTH_TOKEN_PURPOSES, required: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true, expires: 0 },
    usedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

authTokenSchema.index({ userId: 1, purpose: 1 });

export type AuthTokenAttributes = InferSchemaType<typeof authTokenSchema>;

export const AuthToken = model('AuthToken', authTokenSchema);
