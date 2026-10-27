import { getTranslations } from 'next-intl/server';
import { NotFoundScreen } from '@/components/not-found-screen';

export default async function PlatformNotFound() {
  const t = await getTranslations('shell.surface');
  return <NotFoundScreen surfaceLabel={t('platform')} />;
}
