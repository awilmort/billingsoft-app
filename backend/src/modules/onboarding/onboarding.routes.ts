import { DGII_PEER_URLS, type OnboardingResponse } from '@billingsoft/shared';
import { Router } from 'express';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import type { Onboarding } from './onboarding.service';

/**
 * `GET /api/onboarding`: the active Organization's onboarding checklist (implementation plan 10.2)
 * and the URLs it registers with DGII. Mounted behind `tenantFromSession`; open to every member,
 * since it reveals nothing the member's pages do not.
 */
export function onboardingRouter(onboarding: Pick<Onboarding, 'checklist'>): Router {
  const router = Router();

  router.get('/', async (_req, res) => {
    const body: OnboardingResponse = {
      ...(await onboarding.checklist(currentOrganizationId('Reading the onboarding checklist'))),
      peerUrls: DGII_PEER_URLS,
    };
    res.set('Cache-Control', 'no-store').json(body);
  });

  return router;
}
