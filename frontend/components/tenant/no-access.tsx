'use client';

import { useTranslations } from 'next-intl';
import { AuthCard } from '@/components/auth/auth-card';
import { FormError } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useSignOut } from '@/lib/use-session';
import { useSubmit } from '@/lib/use-submit';

/** A signed-in user who holds no active membership: nothing to show but a way out. */
export function NoAccess() {
  const t = useTranslations();
  const signOut = useSubmit(useSignOut(api.logout));
  return (
    <AuthCard
      surfaceLabel={t('shell.surface.tenant')}
      title={t('tenant.noAccess.title')}
      description={t('tenant.noAccess.description')}
    >
      <div className="flex flex-col gap-4">
        <Button variant="outline" onClick={() => void signOut.submit()} disabled={signOut.pending}>
          {t('shell.signOut')}
        </Button>
        <FormError error={signOut.error} />
      </div>
    </AuthCard>
  );
}
