import {
  createPartnerOrganizationRequestSchema,
  ORGANIZATION_HEADER,
  PARTNER_PLAN_ID,
  updatePartnerOrganizationRequestSchema,
  type CreatePartnerOrganizationRequest,
  type PartnerOrganizationResponse,
  type UpdatePartnerOrganizationRequest,
} from '@billingsoft/shared';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { requestActor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { pageSchema } from '../../lib/pagination';
import { parseQuery, validateBody } from '../../middleware/validate';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { Organization } from '../organizations/organization.model';
import type { Partners } from './partners.service';

const listQuerySchema = z.object({
  page: pageSchema,
  externalRef: z.string().trim().min(1).max(100).optional().catch(undefined),
});

/**
 * Lets only a partner's own key through to `/v1/partner/*` (BILLINGSOFT_ARCHITECTURE.md §6.4).
 * Provisioning is the partner's act, not its customers': a request that names a customer
 * Organization is refused rather than quietly reinterpreted.
 */
export const requirePartner: RequestHandler = async (req, _res, next) => {
  if (req.actingFor) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Do not send the ${ORGANIZATION_HEADER} header to partner routes.`,
    );
  }
  const isPartner = await Organization.exists({
    _id: currentOrganizationId('Checking the partner'),
    plan: PARTNER_PLAN_ID,
  });
  if (!isPartner) throw new AppError(403, 'FORBIDDEN', 'This Organization is not a partner.');
  next();
};

/** The handlers of `/v1/partner/organizations`; mount them behind `requirePartner`. */
export function partnerHandlers(partners: Partners) {
  return {
    list: (async (req, res) => {
      const { page, externalRef } = parseQuery(listQuerySchema, req.query);
      res.json(await partners.list(page, requestActor(req), externalRef));
    }) satisfies RequestHandler,

    get: (async (req, res) => {
      const body: PartnerOrganizationResponse = {
        organization: await partners.get(String(req.params.id), requestActor(req)),
      };
      res.json(body);
    }) satisfies RequestHandler,

    create: [
      validateBody(createPartnerOrganizationRequestSchema),
      (async (req, res) => {
        const body: PartnerOrganizationResponse = {
          organization: await partners.create(
            req.body as CreatePartnerOrganizationRequest,
            requestActor(req),
          ),
        };
        res.status(201).json(body);
      }) satisfies RequestHandler,
    ],

    remove: (async (req, res) => {
      await partners.remove(String(req.params.id), requestActor(req));
      res.status(204).end();
    }) satisfies RequestHandler,

    update: [
      validateBody(updatePartnerOrganizationRequestSchema),
      (async (req, res) => {
        const body: PartnerOrganizationResponse = {
          organization: await partners.update(
            String(req.params.id),
            req.body as UpdatePartnerOrganizationRequest,
            requestActor(req),
          ),
        };
        res.json(body);
      }) satisfies RequestHandler,
    ],
  };
}
