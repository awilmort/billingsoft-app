import { model, Schema, type InferSchemaType } from 'mongoose';

export const INVITATION_STATES = ['pending', 'accepted', 'revoked'] as const;
export type InvitationState = (typeof INVITATION_STATES)[number];

/**
 * An Organization's invitation of a person by e-mail (implementation plan 8.2). Nobody is added to
 * the Organization, nor is an account created, until the person accepts it with the link e-mailed
 * to them: so inviting an address neither gives the inviter anything about its owner (not even
 * whether an account exists) nor makes anyone a member against their will.
 *
 * Global rather than tenant-scoped, like `OrganizationMembership`: the invitee opens the link with
 * no Organization in context, so every query here names `organizationId` explicitly. Only the
 * token's SHA-256 is stored.
 */
const invitationSchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    /** As typed by the inviter: where the e-mail went, and the account an acceptance creates. */
    email: { type: String, required: true, lowercase: true, trim: true },
    /** What all aliases of the mailbox share (`canonicalEmail`): one pending invitation per mailbox. */
    emailCanonical: { type: String, required: true, lowercase: true, trim: true },
    /** What the inviter called them; becomes the new account's name. */
    name: { type: String, required: true, trim: true, maxlength: 120 },
    roleId: { type: Schema.Types.ObjectId, ref: 'Role', required: true },
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tokenHash: { type: String, required: true, unique: true },
    state: { type: String, enum: INVITATION_STATES, required: true, default: 'pending' },
    expiresAt: { type: Date, required: true },
    resolvedAt: { type: Date },
  },
  { timestamps: true },
);

// At most one waiting invitation per Organization and mailbox: inviting again replaces it.
invitationSchema.index(
  { organizationId: 1, emailCanonical: 1 },
  { unique: true, partialFilterExpression: { state: 'pending' } },
);
invitationSchema.index({ organizationId: 1, state: 1, createdAt: -1 });

export type InvitationAttributes = InferSchemaType<typeof invitationSchema>;

export const Invitation = model('Invitation', invitationSchema);
