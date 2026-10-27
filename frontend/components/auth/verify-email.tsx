'use client';

import { CheckCircle2, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { api } from '@/lib/api';

type State = { kind: 'verifying' } | { kind: 'verified' } | { kind: 'failed'; error: unknown };

/** Confirms the emailed verification token as soon as the page opens. */
export function VerifyEmail({ token }: { token: string }) {
  const t = useTranslations('auth');
  const [state, setState] = useState<State>({ kind: 'verifying' });
  // Once only, even when React runs effects twice in development: the token is single-use.
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    api.confirmEmailVerification(token).then(
      () => setState({ kind: 'verified' }),
      (error: unknown) => setState({ kind: 'failed', error }),
    );
  }, [token]);

  if (state.kind === 'verifying') {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {t('verifying')}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {state.kind === 'verified' ? (
        <p role="status" className="flex items-center gap-2 text-sm text-success">
          <CheckCircle2 className="size-4" aria-hidden />
          {t('verified')}
        </p>
      ) : (
        <FormError error={state.error} />
      )}
      <Link href="/" className="text-sm text-primary-deep underline-offset-4 hover:underline">
        {t('goToApp')}
      </Link>
    </div>
  );
}
