import { getTranslations } from 'next-intl/server';
import { AuthCard } from '@/components/auth/auth-card';
import { SetPasswordForm, type SetPasswordPurpose } from '@/components/auth/set-password-form';
import { singleSearchParam, type SearchParams } from '@/lib/search-params';

/** A page opened from an emailed link that sets a password: `?token=…`. */
export async function PasswordLinkPage({
  searchParams,
  purpose,
}: {
  searchParams: SearchParams;
  purpose: SetPasswordPurpose;
}) {
  const t = await getTranslations();
  const token = await singleSearchParam(searchParams, 'token');
  return (
    <AuthCard
      surfaceLabel={t('shell.surface.tenant')}
      title={purpose === 'reset' ? t('auth.resetTitle') : t('auth.setupTitle')}
      description={purpose === 'setup' ? t('auth.setupDescription') : undefined}
    >
      {token ? (
        <SetPasswordForm token={token} purpose={purpose} />
      ) : (
        <p className="text-sm text-destructive">{t('auth.invalidLink')}</p>
      )}
    </AuthCard>
  );
}
