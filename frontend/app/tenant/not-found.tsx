import { getTranslations } from 'next-intl/server';
import { NotFoundScreen } from '@/components/not-found-screen';

export default async function TenantNotFound() {
  const t = await getTranslations('shell.surface');
  return <NotFoundScreen surfaceLabel={t('tenant')} />;
}
