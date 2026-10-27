import type { Locale } from '@billingsoft/shared';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Wordmark } from '@/components/brand/wordmark';

/** A surface's 404, inside its own root layout and language (or `locale`, outside any). */
export async function NotFoundScreen({
  surfaceLabel,
  locale,
}: {
  surfaceLabel?: string;
  locale?: Locale;
}) {
  const t = locale
    ? await getTranslations({ locale, namespace: 'notFound' })
    : await getTranslations('notFound');
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 p-4 text-center">
      <Wordmark label={surfaceLabel} />
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground">{t('description')}</p>
      </div>
      <Link href="/" className="text-sm text-primary-deep underline-offset-4 hover:underline">
        {t('home')}
      </Link>
    </main>
  );
}
