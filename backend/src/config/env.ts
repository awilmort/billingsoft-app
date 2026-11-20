import { dgiiEnvironmentSchema, rncSchema } from '@billingsoft/shared';
import { z } from 'zod';

const originSchema = z.url({ protocol: /^https?$/ }).transform((url) => new URL(url).origin);

/** A 256-bit key, base64-encoded: `openssl rand -base64 32`. */
const keySchema = z
  .string()
  .refine(
    (value) => Buffer.from(value, 'base64').length === 32,
    'must be 32 bytes, base64-encoded (openssl rand -base64 32)',
  );

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    MONGODB_URI: z
      .string()
      .regex(/^mongodb(\+srv)?:\/\//, 'must be a mongodb:// or mongodb+srv:// URI'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    /**
     * Reverse-proxy hops to trust for the client IP (Express "trust proxy"): 1 on Render (its load
     * balancer). Not 2, even though browser traffic also passes Vercel's rewrite: integrators call
     * the API directly, and trusting a hop they don't pass through lets them forge X-Forwarded-For
     * (BILLINGSOFT_ARCHITECTURE.md §8). Browser traffic's real client IP arrives with the edge
     * secret instead (middleware/edge.ts).
     */
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    /**
     * The DGII environment the shared directory cache is refreshed for, and the API reports as its
     * default (BILLINGSOFT_ARCHITECTURE.md §3.5). Each Organization's own documents go to its
     * `ambiente`, which platform operators set.
     */
    DGII_ENVIRONMENT: dgiiEnvironmentSchema,
    /**
     * BillingSoft's own RNC: the Organization whose DGII session refreshes the shared DGII
     * directory cache (implementation plan 3.3). Unset, the cache is not refreshed.
     */
    DGII_DIRECTORY_RNC: z.preprocess((value) => value || undefined, rncSchema.optional()),
    /**
     * The dashboard's origin: the only `Origin` accepted on its unsafe requests (CSRF guard), and
     * the base of links in emails. http://app.localhost:3000 locally.
     */
    APP_ORIGIN: originSchema,
    /** The platform console's origin: the only `Origin` accepted on `/api/platform/*` unsafe requests. */
    ADMIN_ORIGIN: originSchema,
    /** The marketing site's origin: the only `Origin` accepted on its contact form's requests. */
    MARKETING_ORIGIN: originSchema,
    /**
     * Shared with the frontend, which adds it to every `/api/*` request it forwards. Proves a
     * request came through the frontend, so the browser API cannot be called directly
     * (BILLINGSOFT_ARCHITECTURE.md §5.2). Generate with `openssl rand -base64 48`.
     */
    EDGE_SECRET: z.string().min(32, 'must be at least 32 characters (openssl rand -base64 48)'),
    /**
     * Encrypts the TOTP secrets of accounts with two-step verification on, and the passwords of
     * Organizations' DGII certification portal accounts (AES-256-GCM, lib/secretBox.ts), so a
     * database copy alone cannot generate their codes or sign in to the portal. Changing it
     * invalidates every enrolled secret and stored portal password.
     */
    TOTP_ENCRYPTION_KEY: keySchema,
    /** The AWS region of the KMS key below: the same as the database's (us-east-1). */
    AWS_REGION: z.string().min(1),
    /**
     * The KMS key signing certificates' private keys are encrypted under (envelope encryption,
     * BILLINGSOFT_ARCHITECTURE.md §4.4): its ARN or `alias/...`. Credentials come from the AWS SDK's
     * usual sources (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY here) and need only
     * `kms:GenerateDataKey` and `kms:Decrypt` on this key.
     */
    KMS_KEY_ID: z.string().regex(/^(arn:aws:kms:|alias\/)/, 'must be a KMS key ARN or alias/...'),
    /** Where contact-form requests from the marketing site are sent (BillingSoft's sales inbox). */
    CONTACT_NOTIFICATION_EMAIL: z.email(),
    /**
     * Where operations alerts go (implementation plan 12.1): BillingSoft's own operators, not the
     * sales inbox. Required in production, where a silent failure is the thing being guarded against.
     */
    OPERATIONS_ALERT_EMAIL: z.preprocess((value) => value || undefined, z.email().optional()),
    /**
     * Whether the monthly billing job (`modules/billing`) starts by itself. It emails each
     * Organization its charge, so it runs by itself in production only: `true` opts in elsewhere,
     * `false` switches it off in production too (an operator can always run it from the console).
     */
    BILLING_AUTORUN: z.enum(['true', 'false']).optional(),
    /**
     * Whether card collection through HandyPay is on (docs/HANDYPAY_INTEGRATION_PLAN.md): checkout,
     * pay links and the webhook. Off by default, and the kill switch: recorded payments and their
     * e-CF are untouched when it is switched off. Needs the two secrets below.
     */
    /**
     * `true`: an Organization BillingSoft charges directly cannot issue without a trial or a paid
     * term, nor more transactions than it has (docs/HANDYPAY_INTEGRATION_PLAN.md). Off by default,
     * so a development database full of unpaid Organizations keeps working.
     */
    SUBSCRIPTION_ENFORCEMENT: z.enum(['true', 'false']).optional(),
    /**
     * Development only. `true`: BillingSoft's own Organization may issue the e-CF of a payment from
     * whatever DGII environment it is in (testecf or certecf), not only production, so issuing can
     * be tried on a development machine. Refused in production: a billing e-CF must be real.
     */
    BILLING_ISSUER_ANY_ENVIRONMENT: z.enum(['true', 'false']).optional(),
    HANDYPAY_ENABLED: z.enum(['true', 'false']).optional(),
    /** The Merchant Portal's API key: `hp_test_…` (sandbox) or `hp_live_…`. Server-side only. */
    HANDYPAY_API_KEY: z.preprocess((value) => value || undefined, z.string().min(10).optional()),
    /** The signing secret of the webhook endpoint (shown once when it is registered). */
    HANDYPAY_WEBHOOK_SECRET: z.preprocess(
      (value) => value || undefined,
      z.string().min(10).optional(),
    ),
    /**
     * Cloudflare Turnstile's secret key: the sign-up, contact and password-reset forms are accepted
     * only with a token it vouches for (lib/turnstile.ts). Optional everywhere: without it the check
     * is simply off and the app runs as usual (index.ts warns in production). Server-side only: the widget's public site key lives in the
     * frontend's environment.
     */
    TURNSTILE_SECRET_KEY: z.preprocess(
      (value) => value || undefined,
      z.string().min(10).optional(),
    ),
    /** `log` writes emails to the log instead of sending them (development only); `resend` sends. */
    EMAIL_TRANSPORT: z.enum(['log', 'resend']).default('log'),
    /** Sender, e.g. `BillingSoft <no-reply@billingsoft.net>`. Required with `resend`. */
    EMAIL_FROM: z.string().min(1).optional(),
    RESEND_API_KEY: z.string().min(1).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && env.EMAIL_TRANSPORT !== 'resend') {
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_TRANSPORT'],
        message: 'must be resend in production: users would never receive their emails',
      });
    }
    if (env.NODE_ENV === 'production' && env.BILLING_ISSUER_ANY_ENVIRONMENT === 'true') {
      ctx.addIssue({
        code: 'custom',
        path: ['BILLING_ISSUER_ANY_ENVIRONMENT'],
        message: 'cannot be true in production: BillingSoft’s own e-CF must be issued for real',
      });
    }
    if (env.NODE_ENV === 'production' && !env.OPERATIONS_ALERT_EMAIL) {
      ctx.addIssue({
        code: 'custom',
        path: ['OPERATIONS_ALERT_EMAIL'],
        message: 'is required in production: alerts would reach nobody',
      });
    }
    if (env.HANDYPAY_ENABLED === 'true') {
      for (const key of ['HANDYPAY_API_KEY', 'HANDYPAY_WEBHOOK_SECRET'] as const) {
        if (!env[key]) {
          ctx.addIssue({ code: 'custom', path: [key], message: 'is required with HandyPay on' });
        }
      }
    }
    // A sandbox key must never take real orders, nor a live key reach a development database.
    if (env.HANDYPAY_API_KEY) {
      const live = env.HANDYPAY_API_KEY.startsWith('hp_live_');
      if (!live && !env.HANDYPAY_API_KEY.startsWith('hp_test_')) {
        ctx.addIssue({
          code: 'custom',
          path: ['HANDYPAY_API_KEY'],
          message: 'must start with hp_test_ or hp_live_',
        });
      } else if (env.NODE_ENV === 'production' && !live) {
        ctx.addIssue({
          code: 'custom',
          path: ['HANDYPAY_API_KEY'],
          message: 'a sandbox (hp_test_) key cannot be used in production',
        });
      } else if (env.NODE_ENV !== 'production' && live) {
        ctx.addIssue({
          code: 'custom',
          path: ['HANDYPAY_API_KEY'],
          message: 'a live (hp_live_) key can only be used in production',
        });
      }
    }
    if (env.EMAIL_TRANSPORT === 'resend') {
      for (const key of ['EMAIL_FROM', 'RESEND_API_KEY'] as const) {
        if (!env[key]) {
          ctx.addIssue({ code: 'custom', path: [key], message: 'is required with resend' });
        }
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

/**
 * Validates the environment once at boot. Throws a single error naming every invalid variable
 * (never echoing values, which may be secrets) so the process fails fast.
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Invalid environment configuration:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}
