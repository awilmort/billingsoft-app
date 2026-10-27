'use client';

import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { FormError } from '@/components/auth/form-parts';

/** What a query shows until it has data: a spinner, or the error it failed with. */
export function QueryStatus({ isPending, error }: { isPending: boolean; error: unknown }) {
  const t = useTranslations('common');
  if (isPending) {
    return (
      <Loader2 className="size-5 animate-spin text-muted-foreground" aria-label={t('loading')} />
    );
  }
  return <FormError error={error} />;
}
