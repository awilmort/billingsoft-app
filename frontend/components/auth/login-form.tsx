'use client';

import { loginRequestSchema } from '@billingsoft/shared';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { api, needsTotpCode, platformApi } from '@/lib/api';
import { safeNextPath } from '@/lib/safe-next';
import { useSchemaSubmit } from '@/lib/use-schema-submit';

const LOGIN = { tenant: api.login, platform: platformApi.login } as const;

/**
 * Sign-in for the dashboard (`tenant`) and the admin console (`platform`), with the same rules:
 * email and password, plus the authenticator's code only for an account that turned two-step
 * verification on — the API says so after a right password, and the code field appears. Afterwards
 * the browser returns to `next` (same-site paths only) or the home page.
 */
export function LoginForm({ surface, next }: { surface: keyof typeof LOGIN; next?: string }) {
  const t = useTranslations('auth');
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [askCode, setAskCode] = useState(false);
  const { submit, pending, error, fieldErrors } = useSchemaSubmit(
    loginRequestSchema,
    async (request) => {
      try {
        await LOGIN[surface](request);
      } catch (err) {
        if (needsTotpCode(err)) setAskCode(true);
        throw err;
      }
    },
  );

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await submit({ email, password, ...(askCode && { totpCode }) })) {
      router.replace(safeNextPath(next));
    } else if (askCode) {
      // A code works once: whatever failed, the next attempt needs a fresh one.
      setTotpCode('');
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <FormField
        label={t('email')}
        type="email"
        autoComplete="username"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        error={fieldErrors.email}
        required
      />
      <FormField
        label={t('password')}
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        error={fieldErrors.password}
        required
      />
      {askCode && (
        <FormField
          label={t('totpCode')}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          autoFocus
          value={totpCode}
          onChange={(event) => setTotpCode(event.target.value)}
          error={fieldErrors.totpCode}
          hint={t('totpHint')}
          required
        />
      )}
      <Button type="submit" size="lg" className="h-11" disabled={pending}>
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {pending ? t('signingIn') : t('signIn')}
      </Button>
      {/* Asking for the code is the next step, not an error to announce. */}
      <FormError error={needsTotpCode(error) ? null : error} />
      {surface === 'tenant' && (
        <Link
          href="/olvide-contrasena"
          className="text-center text-sm text-primary-deep underline-offset-4 hover:underline"
        >
          {t('forgotLink')}
        </Link>
      )}
    </form>
  );
}
