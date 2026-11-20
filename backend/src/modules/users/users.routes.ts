import {
  inviteUserRequestSchema,
  updateMembershipRequestSchema,
  type InvitationResponse,
  type InviteUserRequest,
  type TeamMemberResponse,
  type TeamResponse,
  type UpdateMembershipRequest,
} from '@billingsoft/shared';
import { Router } from 'express';
import { INVITATIONS_PER_HOUR, perUserHourlyRateLimit } from '../../middleware/rateLimit';
import { validateBody } from '../../middleware/validate';
import { requirePermission } from '../roles/permissions';
import type { Team } from './team.service';

/**
 * `/api/users`: the Organization's users (implementation plan 8.2). Mounted behind
 * `tenantFromSession`; needs `billing.users`.
 */
export function usersRouter(team: Team): Router {
  const router = Router();
  router.use(requirePermission('billing.users'));

  router.get('/', async (_req, res) => {
    const body: TeamResponse = await team.list();
    res.json(body);
  });

  router.post(
    '/',
    perUserHourlyRateLimit(INVITATIONS_PER_HOUR),
    validateBody(inviteUserRequestSchema),
    async (req, res) => {
      const invitation = await team.invite(req.body as InviteUserRequest, req.user!.userId);
      const body: InvitationResponse = { invitation };
      res.status(201).json(body);
    },
  );

  router.delete('/invitations/:invitationId', async (req, res) => {
    await team.revokeInvitation(String(req.params.invitationId), req.user!.userId);
    res.status(204).end();
  });

  router.patch('/:userId', validateBody(updateMembershipRequestSchema), async (req, res) => {
    const member = await team.update(
      String(req.params.userId),
      req.body as UpdateMembershipRequest,
      req.user!.userId,
    );
    const body: TeamMemberResponse = { member };
    res.json(body);
  });

  return router;
}
