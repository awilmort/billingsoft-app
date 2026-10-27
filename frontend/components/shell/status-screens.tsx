'use client';

import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { FormError } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';

/** While a signed-in surface works out who is signed in. */
export function FullPageSpinner() {
  const t = useTranslations('common');
  return (
    <main className="flex min-h-dvh items-center justify-center">
      <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label={t('loading')} />
    </main>
  );
}

/** When that failed for a reason other than being signed out (the API is down, for instance). */
export function FullPageError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const t = useTranslations('common');
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-4">
      <FormError error={error} />
      <Button variant="outline" onClick={onRetry}>
        {t('retry')}
      </Button>
    </main>
  );
}
