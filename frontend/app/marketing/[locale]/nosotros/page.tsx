import { getTranslations } from 'next-intl/server';
import { MarketingPage, PageIntro } from '@/components/marketing/marketing-page';
import { resolveLocale } from '@/lib/i18n';
import { metadataFor } from '@/lib/marketing-metadata';

export const generateMetadata = metadataFor('about');

const SECTIONS = ['mission', 'approach', 'security'] as const;

export default async function AboutPage({ params }: PageProps<'/marketing/[locale]/nosotros'>) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'marketing.about' });

  return (
    <MarketingPage page="about" locale={locale}>
      <PageIntro title={t('title')} lead={t('lead')} />
      <div className="mx-auto grid w-full max-w-6xl gap-10 px-4 py-16 sm:px-6 md:grid-cols-3">
        {SECTIONS.map((section) => (
          <section key={section} className="flex flex-col gap-2">
            <h2 className="text-lg font-semibold">{t(`sections.${section}.title`)}</h2>
            <p className="text-muted-foreground">{t(`sections.${section}.description`)}</p>
          </section>
        ))}
      </div>
    </MarketingPage>
  );
}
