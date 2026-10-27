import { getTranslations } from 'next-intl/server';
import { AuthCard } from '@/components/auth/auth-card';
import { LoginForm } from '@/components/auth/login-form';
import { titleFrom } from '@/lib/metadata';
import { NEXT_PARAM } from '@/lib/safe-next';
import { singleSearchParam, type SearchParams } from '@/lib/search-params';

export const generateMetadata = titleFrom('login');

/** `?next=` is where to return after signing in (validated as a same-site path by the form). */
export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations();
  const next = await singleSearchParam(searchParams, NEXT_PARAM);
  return (
    <AuthCard
      surfaceLabel={t('shell.surface.tenant')}
      title={t('auth.signIn')}
      description={t('auth.loginDescription')}
    >
      <LoginForm surface="tenant" next={next || undefined} />
    </AuthCard>
  );
}
