'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { TermsCheckbox } from '@/components/legal/terms-checkbox';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useSubmit } from '@/lib/use-submit';

/**
 * Asked of an Organization that has not accepted the version of the terms and conditions in force:
 * those that predate this version, or that changed since. Subscribing and buying ask for the same
 * acceptance, so this is for whoever wants it settled first; it is never ticked for them.
 */
export function TermsPrompt() {
  const t = useTranslations('subscription.terms');
  const queryClient = useQueryClient();
  const [accepted, setAccepted] = useState(false);
  const accept = useSubmit(async () => {
    await api.acceptTerms();
    await queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_QUERY_KEY });
  });
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-primary/40 bg-primary/5 p-4 text-sm">
      <h2 className="text-base font-semibold">{t('promptTitle')}</h2>
      <p className="text-muted-foreground">{t('promptBody')}</p>
      <TermsCheckbox checked={accepted} onChange={setAccepted} disabled={accept.pending} />
      <FormError error={accept.error} />
      <div>
        <Button disabled={!accepted || accept.pending} onClick={() => void accept.submit()}>
          {accept.pending && <Loader2 className="animate-spin" aria-hidden />}
          {t('accept')}
        </Button>
      </div>
    </section>
  );
}
