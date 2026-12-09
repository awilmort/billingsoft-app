import type { PartnerStatementResponse } from '@billingsoft/shared';
import { Router, type RequestHandler } from 'express';
import { requestActor } from '../../lib/actor';
import { requirePermission } from '../roles/permissions';
import { partnerHandlers, requirePartner } from './partners.routes';
import type { Partners } from './partners.service';
import type { PartnerStatementService } from './statement.service';

/**
 * The statement's read handler — what the partner owes BillingSoft this month — shared by the
 * dashboard (`/api/partner/statement`) and the public API (`/v1/partner/statement`), each mounted
 * behind its own authentication and `requirePartner`.
 */
export function statementHandlers(statements: Pick<PartnerStatementService, 'current'>) {
  return {
    get: (async (req, res) => {
      const body: PartnerStatementResponse = {
        statement: await statements.current(requestActor(req)),
      };
      res.set('Cache-Control', 'no-store').json(body);
    }) satisfies RequestHandler,
  };
}

/**
 * `/api/partner`: what a partner sees of the Organizations it provisioned, for the people who
 * manage its subscription: its statement, and the Organizaciones page, which is read-only (the
 * partner provisions and changes them through the API, not here). Mounted behind
 * `tenantFromSession`; needs `billing.subscription.manage`, like the amounts the subscription
 * shows, and an Organization that is a partner.
 */
export function partnerRouter(
  statements: Pick<PartnerStatementService, 'current'>,
  partners: Partners,
): Router {
  const router = Router();
  router.use(requirePermission('billing.subscription.manage'), requirePartner);
  router.get('/statement', statementHandlers(statements).get);
  router.get(
    '/organizations',
    (_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    },
    partnerHandlers(partners).list,
  );
  return router;
}
