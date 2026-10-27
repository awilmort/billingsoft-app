import { getTranslations } from 'next-intl/server';
import { AuthCard } from '@/components/auth/auth-card';
import { VerifyEmail } from '@/components/auth/verify-email';
import { titleFrom } from '@/lib/metadata';
import { singleSearchParam, type SearchParams } from '@/lib/search-params';

export const generateMetadata = titleFrom('verifyEmail');

/** Opened from the verification email: `?token=…`. */
export default async function VerifyEmailPage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations();
  const token = await singleSearchParam(searchParams, 'token');
  return (
    <AuthCard surfaceLabel={t('shell.surface.tenant')} title={t('auth.verifyTitle')}>
      {token ? (
        <VerifyEmail token={token} />
      ) : (
        <p className="text-sm text-destructive">{t('auth.invalidLink')}</p>
      )}
    </AuthCard>
  );
}
