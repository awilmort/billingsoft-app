import {
  totpConfirmRequestSchema,
  totpDisableRequestSchema,
  type TotpConfirmRequest,
  type TotpDisableRequest,
  type TotpSetupResponse,
} from '@billingsoft/shared';
import { Router, type Request } from 'express';
import type { Types } from 'mongoose';
import { currentPasswordRateLimit } from '../../middleware/rateLimit';
import { validateBody } from '../../middleware/validate';
import { revokeOtherSessions } from '../sessions/session.service';
import type { TwoFactorModel, TwoFactorService } from './twoFactor';

export type TwoFactorChange = 'enabled' | 'disabled';

export interface TwoFactorRouterDependencies {
  twoFactor: TwoFactorService;
  /** The signed-in account's model: `User` on the dashboard, `PlatformUser` on the console. */
  model: TwoFactorModel;
  /** The signed-in account: its id, and the email its authenticator app labels it with. */
  identify: (req: Request) => Promise<{ id: Types.ObjectId; email: string }>;
  /** Audit-logs each change. */
  onChange: (accountId: Types.ObjectId, change: TwoFactorChange) => Promise<void>;
  now: () => Date;
}

/**
 * `…/me/totp/*`: the signed-in account turns two-step verification on or off for itself. Mounted
 * behind the surface's session check, on both surfaces.
 */
export function twoFactorRouter({
  twoFactor,
  model,
  identify,
  onChange,
  now,
}: TwoFactorRouterDependencies): Router {
  const router = Router();

  router.post('/', async (req, res) => {
    const { id, email } = await identify(req);
    const body: TotpSetupResponse = await twoFactor.begin(model, id, email);
    res.set('Cache-Control', 'no-store').json(body);
  });

  router.post('/confirm', validateBody(totpConfirmRequestSchema), async (req, res) => {
    const { id } = await identify(req);
    await twoFactor.confirm(model, id, (req.body as TotpConfirmRequest).code, now());
    // Sessions opened before had no second factor: only the one that turned it on stays open.
    await revokeOtherSessions(req.authSession!);
    await onChange(id, 'enabled');
    res.status(204).end();
  });

  router.post(
    '/disable',
    validateBody(totpDisableRequestSchema),
    currentPasswordRateLimit(),
    async (req, res) => {
      const { id } = await identify(req);
      await twoFactor.disable(model, id, (req.body as TotpDisableRequest).password);
      await onChange(id, 'disabled');
      res.status(204).end();
    },
  );

  return router;
}
