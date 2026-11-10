import {
  signupRequestSchema,
  type ParsedSignupRequest,
  type SignupResponse,
} from '@billingsoft/shared';
import { Router } from 'express';
import { signupRateLimit } from '../../middleware/rateLimit';
import { validateBody } from '../../middleware/validate';
import type { Signup } from './signup.service';

/**
 * `POST /api/signup`: the marketing site's free-trial sign-up. Rate-limited per client before
 * anything else runs.
 */
export function signupRouter(signup: Signup): Router {
  const router = Router();

  router.post('/', signupRateLimit(), validateBody(signupRequestSchema), async (req, res) => {
    const body: SignupResponse = await signup.signUp(req.body as ParsedSignupRequest);
    res.status(201).json(body);
  });

  return router;
}
