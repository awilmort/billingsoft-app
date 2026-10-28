import { FlaskConical, HeartHandshake, MessageSquareText, ShieldCheck } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { CtaBand } from '@/components/marketing/cta-band';
import { MarketingPage, PageIntro } from '@/components/marketing/marketing-page';
import { CONTAINER, Eyebrow, IconTile, Section } from '@/components/marketing/section';
import { resolveLocale } from '@/lib/i18n';
import { metadataFor } from '@/lib/marketing-metadata';
import { cn } from '@/lib/utils';

export const generateMetadata = metadataFor('about');

const STORY = ['law', 'us'] as const;

const PRINCIPLES = [
  { key: 'clarity', icon: MessageSquareText },
  { key: 'rigor', icon: FlaskConical },
  { key: 'security', icon: ShieldCheck },
  { key: 'closeness', icon: HeartHandshake },
] as const;

export default async function AboutPage({ params }: PageProps<'/marketing/[locale]/nosotros'>) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'marketing.about' });

  return (
    <MarketingPage page="about" locale={locale}>
      <PageIntro eyebrow={t('eyebrow')} title={t('title')} lead={t('lead')} />

      <div className={cn(CONTAINER, 'grid items-start gap-10 py-16 sm:py-24 lg:grid-cols-2')}>
        <section className="flex flex-col gap-4">
          <h2 className="text-3xl font-semibold tracking-tight">{t('story.title')}</h2>
          {STORY.map((paragraph) => (
            <p
              key={paragraph}
              className="text-lg leading-relaxed text-pretty text-muted-foreground"
            >
              {t(`story.paragraphs.${paragraph}`)}
            </p>
          ))}
        </section>
        <section className="relative overflow-hidden rounded-3xl bg-inverse p-8 text-inverse-foreground sm:p-10">
          <div aria-hidden className="absolute top-8 right-8 size-10 leaf bg-highlight" />
          <div className="relative flex flex-col gap-4">
            <Eyebrow inverse>{t('mission.title')}</Eyebrow>
            <p className="text-2xl leading-snug font-semibold text-balance">
              {t('mission.description')}
            </p>
          </div>
        </section>
      </div>

      <Section tone="card" eyebrow={t('principles.eyebrow')} title={t('principles.title')}>
        <ul className="grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
          {PRINCIPLES.map(({ key, icon }) => (
            <li key={key} className="flex flex-col gap-3">
              <IconTile icon={icon} />
              <h3 className="text-lg font-semibold">{t(`principles.items.${key}.title`)}</h3>
              <p className="text-pretty text-muted-foreground">
                {t(`principles.items.${key}.description`)}
              </p>
            </li>
          ))}
        </ul>
      </Section>

      <CtaBand page="about" locale={locale} />
    </MarketingPage>
  );
}
