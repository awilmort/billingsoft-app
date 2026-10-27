import { model, Schema, type InferSchemaType } from 'mongoose';

/**
 * The surfaces a session can be opened on, each with its own principal (BILLINGSOFT_ARCHITECTURE.md
 * §5.2): `tenant` (the dashboard) for a `User`, `platform` (the admin console) for a
 * `PlatformUser`. A session only ever works on its own surface.
 */
export const SESSION_SURFACES = ['tenant', 'platform'] as const;

export type SessionSurface = (typeof SESSION_SURFACES)[number];

/**
 * A signed-in browser (BILLINGSOFT_ARCHITECTURE.md §5.2). Only the SHA-256 of the session token is
 * stored, so a database leak does not hand out working sessions. Global: looked up by token before
 * any tenant context exists. Valid while both expiries are in the future; MongoDB deletes it after
 * the absolute one.
 */
const sessionSchema = new Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    surface: { type: String, enum: SESSION_SURFACES, required: true, immutable: true },
    /** The dashboard user (tenant sessions only). */
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true, immutable: true },
    /** The operator (platform sessions only). */
    platformUserId: {
      type: Schema.Types.ObjectId,
      ref: 'PlatformUser',
      index: true,
      immutable: true,
    },
    /** The Organization a tenant session acts for; null until the user picks one. */
    activeOrganizationId: { type: Schema.Types.ObjectId, ref: 'Organization', default: null },
    /** Pushed forward as the session is used (session.service.ts). */
    idleExpiresAt: { type: Date, required: true },
    absoluteExpiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true },
);

/** Exactly the surface's own principal, so a session can never be read as the other kind. */
sessionSchema.pre('validate', function () {
  if (this.surface === 'tenant') {
    if (!this.userId) this.invalidate('userId', 'a tenant session needs a user');
    if (this.platformUserId) this.invalidate('platformUserId', 'a tenant session has no operator');
  } else if (this.surface === 'platform') {
    if (!this.platformUserId)
      this.invalidate('platformUserId', 'a platform session needs an operator');
    if (this.userId) this.invalidate('userId', 'a platform session has no user');
    if (this.activeOrganizationId) {
      this.invalidate('activeOrganizationId', 'a platform session acts for no Organization');
    }
  }
});

export type SessionAttributes = InferSchemaType<typeof sessionSchema>;

export const Session = model('Session', sessionSchema);
