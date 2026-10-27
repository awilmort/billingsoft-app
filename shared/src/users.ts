import { z } from 'zod';
import { emailSchema } from './auth';
import { objectIdSchema } from './ids';

/**
 * Contracts of the Organization's users, `/api/users` (implementation plan 8.2): the people with a
 * membership in it, and the role each holds there.
 */

/** `POST /api/users` — invites someone by e-mail with a role; a new user is emailed a link. */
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
});
export type TeamResponse = z.infer<typeof teamResponseSchema>;

/** `POST /api/users` (201), `PATCH /api/users/:userId`. */
export const teamMemberResponseSchema = z.object({ member: teamMemberSchema });
export type TeamMemberResponse = z.infer<typeof teamMemberResponseSchema>;
