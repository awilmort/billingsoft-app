'use client';

import { Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, FormStatus } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useSubmit } from '@/lib/use-submit';

/**
 * Asks for a reset link. The confirmation reads the same whether or not the address has an account
 * — the API answers identically, so the page must not suggest otherwise.
 */
export function ForgotPasswordForm() {
  const t = useTranslations('auth');
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const { submit, pending, error, fieldErrors } = useSubmit(api.requestPasswordReset);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await submit(email)) setSent(true);
  }

  const backToLogin = (
    <Link href="/login" className="text-sm text-primary-deep underline-offset-4 hover:underline">
      {t('backToLogin')}
    </Link>
  );

  if (sent) {
    return (
      <div className="flex flex-col gap-4">
        <FormStatus>{t('forgotSent')}</FormStatus>
        {backToLogin}
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <FormField
        label={t('email')}
        type="email"
        autoComplete="email"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        error={fieldErrors.email}
        required
      />
      <Button type="submit" size="lg" className="h-11" disabled={pending}>
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {t('sendLink')}
      </Button>
      <FormError error={error} />
      <div className="text-center">{backToLogin}</div>
    </form>
  );
}
