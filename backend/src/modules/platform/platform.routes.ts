import {
  createOrganizationRequestSchema,
  loginRequestSchema,
  updateOrganizationRequestSchema,
  type CertificationState,
  type CreateOrganizationResponse,
  type LoginRequest,
  type MonitoringResponse,
  type PartnerStatementResponse,
  type PlatformMeResponse,
  type PlatformContingencyListResponse,
  type PlatformOnboardingListResponse,
  type PlatformOrganizationListResponse,
  type PlatformOrganizationResponse,
  type SubscriptionResponse,
  type UpdateOrganizationRequest,
} from '@billingsoft/shared';
import { Router } from 'express';
import type { z } from 'zod';
import { AppError } from '../../lib/errors';
import { loginRateLimit } from '../../middleware/rateLimit';
import { requireOperator } from '../../middleware/session';
import { validateBody } from '../../middleware/validate';
import { clearSessionCookie, deleteSession, setSessionCookie } from '../sessions/session.service';
import type { PlatformAuthService } from './platformAuth.service';
import type { Onboarding } from '../onboarding/onboarding.service';
import type { Monitoring } from '../monitoring/monitoring.service';
import type { Contingencies } from '../contingency/contingency.service';
import type { PlatformOrganizationsService } from './platformOrganizations.service';
import { PlatformUser } from './platformUser.model';

export interface PlatformRouterDependencies {
  platformAuth: PlatformAuthService;
  organizations: PlatformOrganizationsService;
  contingencies: Pick<Contingencies, 'listOpen'>;
  onboarding: Pick<Onboarding, 'board'>;
  monitoring: Pick<Monitoring, 'snapshot'>;
  /** The Billing section's routes (`modules/billing`), under `/billing`. */
  billing: Router;
  now: () => Date;
}

/**
 * `/api/platform/*`: the admin console's API (BILLINGSOFT_ARCHITECTURE.md §5.4). Mounted behind
 * `loadSession('platform')`, so only an operator's session is ever recognized here.
 */
export function platformRouter({
  platformAuth,
  organizations,
  contingencies,
  onboarding,
  monitoring,
  billing,
  now,
}: PlatformRouterDependencies): Router {
  const router = Router();

  router.post(
    '/auth/login',
    validateBody(loginRequestSchema),
    loginRateLimit(),
    async (req, res) => {
      const { email, password, totpCode } = req.body as LoginRequest;
      // A session already in the browser is replaced, never reused across a login (fixation).
      if (req.authSession) await deleteSession(req.authSession._id);

      const { token, session } = await platformAuth.login(email, password, totpCode, now());
      setSessionCookie(res, token, session);
      res.status(204).end();
    },
  );

  router.post('/auth/logout', async (req, res) => {
    if (req.authSession) await deleteSession(req.authSession._id);
    clearSessionCookie(res);
    res.status(204).end();
  });

  router.use(requireOperator);
  router.use('/billing', billing);

  router.get('/me', async (req, res) => {
    const operator = await PlatformUser.findById(req.operator!.platformUserId);
    if (!operator) throw new AppError(401, 'UNAUTHENTICATED', 'Inicie sesión para continuar.');

    const body: PlatformMeResponse = {
      operator: {
        id: String(operator._id),
        email: operator.email,
        name: operator.name,
        totpEnabled: operator.totpEnabledAt !== null,
      },
    };
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.get('/onboarding', async (req, res) => {
    const body: PlatformOnboardingListResponse = {
      organizations: await onboarding.board(req.operator!.platformUserId),
    };
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.get('/monitoring', async (_req, res) => {
    const body: MonitoringResponse = await monitoring.snapshot();
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.get('/contingencies', async (req, res) => {
    const body: PlatformContingencyListResponse = {
      contingencies: await contingencies.listOpen(req.operator!.platformUserId),
    };
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.get('/organizations', async (_req, res) => {
    const body: PlatformOrganizationListResponse = { organizations: await organizations.list() };
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.post('/organizations', validateBody(createOrganizationRequestSchema), async (req, res) => {
    const body: CreateOrganizationResponse = await organizations.create(
      req.body as z.output<typeof createOrganizationRequestSchema>,
      req.operator!.platformUserId,
      now(),
    );
    res.status(201).json(body);
  });

  router.get('/organizations/:id', async (req, res) => {
    const body: PlatformOrganizationResponse = {
      organization: await organizations.get(req.params.id),
    };
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.get('/organizations/:id/certification', async (req, res) => {
    const body: CertificationState = await organizations.certification(req.params.id);
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.get('/organizations/:id/subscription', async (req, res) => {
    const body: SubscriptionResponse = {
      subscription: await organizations.subscription(req.params.id),
    };
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.get('/organizations/:id/statement', async (req, res) => {
    const body: PartnerStatementResponse = {
      statement: await organizations.partnerStatement(req.params.id, req.operator!.platformUserId),
    };
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.patch(
    '/organizations/:id',
    validateBody(updateOrganizationRequestSchema),
    async (req, res) => {
      const body: PlatformOrganizationResponse = {
        organization: await organizations.update(
          req.params.id as string,
          req.body as UpdateOrganizationRequest,
          req.operator!.platformUserId,
          now(),
        ),
      };
      res.json(body);
    },
  );

  return router;
}
