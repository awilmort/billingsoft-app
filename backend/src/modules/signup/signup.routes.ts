import {
  signupRequestSchema,
  type ParsedSignupRequest,
  type SignupResponse,
} from '@billingsoft/shared';
import { Router } from 'express';
import type { Turnstile } from '../../lib/turnstile';
import {
  signupCeilingRateLimit,
  signupMailboxRateLimit,
  signupRateLimit,
} from '../../middleware/rateLimit';
import { requireHuman } from '../../middleware/turnstile';
import { validateBody } from '../../middleware/validate';
import type { Signup } from './signup.service';

/**
 * `POST /api/signup`: the marketing site's free-trial sign-up. Rate-limited per client before
 * anything else runs.
 */
export function signupRouter(signup: Signup, turnstile: Turnstile): Router {
  const router = Router();

  // This IP first, so a flood is turned away before it costs a call to Cloudflare. The limits
  // after the person check count only requests that passed it: a script that cannot solve the
  // widget must not be able to use up everyone's allowance, or one mailbox's.
  router.post(
    '/',
    signupRateLimit(),
    validateBody(signupRequestSchema),
    requireHuman(turnstile, 'signup'),
    signupCeilingRateLimit(),
    signupMailboxRateLimit(),
    async (req, res) => {
      const body: SignupResponse = await signup.signUp(req.body as ParsedSignupRequest, {
        ip: req.ip,
        userAgent: req.get('user-agent'),
      });
      res.status(201).json(body);
    },
  );

  return router;
}
