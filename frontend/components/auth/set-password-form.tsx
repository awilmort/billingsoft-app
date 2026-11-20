'use client';

import { PASSWORD_MIN_LENGTH, setPasswordFromLinkSchema } from '@billingsoft/shared';
import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, FormStatus } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useSchemaSubmit } from '@/lib/use-schema-submit';

/** What an emailed link that sets a password is for. */
export type SetPasswordPurpose = 'reset' | 'setup';

const ACTIONS = {
  reset: api.confirmPasswordReset,
  setup: api.confirmAccountSetup,
} as const;

/**
 * Sets a password from an emailed link's token: a reset (`/restablecer-contrasena`) or a
 * provisioned user's first password (`/activar-cuenta`).
 */
export function SetPasswordForm({
  token,
  purpose,
}: {
  token: string;
  purpose: SetPasswordPurpose;
}) {
  const t = useTranslations('auth');
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const { submit, pending, error, fieldErrors } = useSchemaSubmit(
    setPasswordFromLinkSchema,
    ({ token: linkToken, newPassword }) => ACTIONS[purpose](linkToken, newPassword),
  );

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await submit({ token, newPassword: password })) setDone(true);
  }

  if (done) {
    return (
      <div className="flex flex-col gap-4">
        <FormStatus>{purpose === 'reset' ? t('resetDone') : t('setupDone')}</FormStatus>
        <Button asChild size="lg" className="h-11">
          <Link href="/login">{t('signIn')}</Link>
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <FormField
        label={t('newPassword')}
        type="password"
        autoComplete="new-password"
        minLength={PASSWORD_MIN_LENGTH}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        error={fieldErrors.newPassword}
        hint={t('passwordHint', { min: PASSWORD_MIN_LENGTH })}
        required
      />
      <Button type="submit" size="lg" className="h-11" disabled={pending}>
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {t('savePassword')}
      </Button>
      <FormError error={error} />
    </form>
  );
}
