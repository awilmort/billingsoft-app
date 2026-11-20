import { z } from 'zod';
import { emailedTokenSchema, emailSchema, newPasswordSchema } from './auth';
import { objectIdSchema } from './ids';

/**
 * Contracts of the Organization's users, `/api/users` (implementation plan 8.2): the people with a
 * membership in it, and the role each holds there.
 */

/**
 * `POST /api/users` — invites someone by e-mail with a role. Nobody is added: the person is e-mailed
 * an invitation and joins only by accepting it. Inviting an address again replaces its invitation
 * (a new link, the role chosen now), which is also how one is sent again.
 */
export const inviteUserRequestSchema = z.object({
  name: z.string().trim().min(1, 'Ingrese el nombre.').max(120, 'El nombre es demasiado largo.'),
  email: emailSchema,
  roleId: z.string().min(1, 'Elija un rol.').pipe(objectIdSchema),
});
export type InviteUserRequest = z.input<typeof inviteUserRequestSchema>;

/** `PATCH /api/users/:userId` — changes the user's role here, or deactivates/reactivates them. */
export const updateMembershipRequestSchema = z
  .object({ roleId: objectIdSchema, isActive: z.boolean() })
  .partial()
  .strict()
  .refine((update) => Object.keys(update).length > 0, 'Indique al menos un cambio.');
export type UpdateMembershipRequest = z.infer<typeof updateMembershipRequestSchema>;

export const teamMemberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  roleId: z.string(),
  /** Null if the membership's role no longer exists. */
  roleName: z.string().nullable(),
  isOrgOwner: z.boolean(),
  /** A deactivated membership cannot act for the Organization. */
  isActive: z.boolean(),
  /** Invited, and has not chosen a password yet. */
  pending: z.boolean(),
});
export type TeamMember = z.infer<typeof teamMemberSchema>;

/** An invitation not yet accepted: who was asked, with which role, and until when. */
export const invitationSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  roleId: z.string(),
  /** Null if the role no longer exists. */
  roleName: z.string().nullable(),
  invitedAt: z.string(),
  expiresAt: z.string(),
});
export type Invitation = z.infer<typeof invitationSchema>;

export const roleChoiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  isSystem: z.boolean(),
});
export type RoleChoice = z.infer<typeof roleChoiceSchema>;

/** `GET /api/users` — by name — and the roles an invitation or change can choose from. */
export const teamResponseSchema = z.object({
  members: z.array(teamMemberSchema),
  roles: z.array(roleChoiceSchema),
  /** Invitations waiting for an answer. */
  invitations: z.array(invitationSchema),
});
export type TeamResponse = z.infer<typeof teamResponseSchema>;

/** `POST /api/users` (201), `PATCH /api/users/:userId`. */
export const teamMemberResponseSchema = z.object({ member: teamMemberSchema });
export type TeamMemberResponse = z.infer<typeof teamMemberResponseSchema>;

/**
 * `POST /api/users` (201). Always the same answer: whether the address already has a BillingSoft
 * account is never revealed to the Organization inviting it.
 */
export const invitationResponseSchema = z.object({ invitation: invitationSchema });
export type InvitationResponse = z.infer<typeof invitationResponseSchema>;

/** `GET /api/auth/invitation?token=` — what the invitation's e-mail link is about, to its holder. */
export const invitationPreviewSchema = z.object({
  organizationName: z.string(),
  /** The address the invitation was sent to. */
  email: z.string(),
  /** Whether the person must choose a password to accept (no account, or one never activated). */
  needsPassword: z.boolean(),
});
export type InvitationPreview = z.infer<typeof invitationPreviewSchema>;

/**
 * `POST /api/auth/invitation/accept` — 204. Someone with an account accepts signed in as that
 * account, with no password; someone without one chooses a password, which creates it.
 */
export const acceptInvitationRequestSchema = z.object({
  token: emailedTokenSchema,
  newPassword: newPasswordSchema.optional(),
});
export type AcceptInvitationRequest = z.infer<typeof acceptInvitationRequestSchema>;
