import { getTranslations } from 'next-intl/server';
import { AuthCard } from '@/components/auth/auth-card';
import { LoginForm } from '@/components/auth/login-form';
import { titleFrom } from '@/lib/metadata';
import { NEXT_PARAM } from '@/lib/safe-next';
import { singleSearchParam, type SearchParams } from '@/lib/search-params';

export const generateMetadata = titleFrom('login');

export default async function PlatformLoginPage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations();
  const next = await singleSearchParam(searchParams, NEXT_PARAM);
  return (
    <AuthCard
      surfaceLabel={t('shell.surface.platform')}
      title={t('auth.signIn')}
      description={t('auth.platformLoginDescription')}
    >
      <LoginForm surface="platform" next={next || undefined} />
    </AuthCard>
  );
}
