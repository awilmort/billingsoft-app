import {
  updateOrganizationSettingsRequestSchema,
  type OrganizationSettingsResponse,
} from '@billingsoft/shared';
import { Router } from 'express';
import mongoose from 'mongoose';
import type { z } from 'zod';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { validateBody } from '../../middleware/validate';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { userActor } from '../../lib/actor';
import { recordAudit } from '../audit/audit';
import { requirePermission } from '../roles/permissions';
import { documentDefaultsOf } from './documentDefaults';
import { Organization, type OrganizationAttributes } from './organization.model';

type Settings = z.output<typeof updateOrganizationSettingsRequestSchema>;

const FIELDS = [
  'razonSocial',
  'tradeName',
  'address',
  'email',
  'defaultTax',
  'pricesIncludeTax',
  'legalTip',
] as const;

const toBody = (organization: OrganizationAttributes): OrganizationSettingsResponse => ({
  organization: {
    rnc: organization.rnc,
    razonSocial: organization.razonSocial,
    tradeName: organization.tradeName ?? undefined,
    address: organization.address ?? undefined,
    email: organization.email ?? undefined,
    defaultTax: organization.defaultTax,
    ...documentDefaultsOf(organization),
  },
});

/**
 * `/api/organization`: the active Organization's own business details (implementation plan 8.2).
 * Mounted behind `tenantFromSession`; needs `billing.settings.manage`. A change is audit-logged
 * with the old and new value of each field that changed.
 */
export function organizationSettingsRouter(logger: Logger): Router {
  const router = Router();
  router.use(requirePermission('billing.settings.manage'));

  const current = async () => {
    const organization = await Organization.findById(currentOrganizationId('Reading settings'));
    if (!organization) throw new AppError(404, 'NOT_FOUND', 'Organización no encontrada.');
    return organization;
  };

  router.get('/', async (_req, res) => {
    res.json(toBody(await current()));
  });

  router.put('/', validateBody(updateOrganizationSettingsRequestSchema), async (req, res) => {
    const changes = req.body as Settings;
    const organization = await mongoose.connection.transaction(async (session) => {
      const stored = await Organization.findById(
        currentOrganizationId('Updating settings'),
      ).session(session);
      if (!stored) throw new AppError(404, 'NOT_FOUND', 'Organización no encontrada.');
      const diff: Record<string, { from: unknown; to: unknown }> = {};
      for (const field of FIELDS) {
        const from = stored[field] ?? undefined;
        if (from !== changes[field]) diff[field] = { from, to: changes[field] };
        // A field left blank is removed.
        stored.set(field, changes[field]);
      }
      // The fees are a list, replaced whole: changed when they are not what they were.
      const fees = documentDefaultsOf(stored).fees;
      if (JSON.stringify(fees) !== JSON.stringify(changes.fees)) {
        diff.fees = { from: fees, to: changes.fees };
      }
      stored.set('fees', changes.fees);
      if (Object.keys(diff).length > 0) {
        await stored.save({ session });
        await recordAudit(
          {
            actor: userActor(req.user!.userId),
            action: 'organization.settings_updated',
            details: diff,
          },
          logger,
          session,
        );
      }
      return stored;
    });
    res.json(toBody(organization));
  });

  return router;
}
