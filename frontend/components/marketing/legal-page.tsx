import type { Locale } from '@billingsoft/shared';
import { getFormatter, getTranslations } from 'next-intl/server';
import { MarketingPage } from '@/components/marketing/marketing-page';
import type { LegalDocument } from '@/content/legal/types';
import type { MarketingPage as Page } from '@/lib/marketing-routes';

/** A legal document (terms, privacy) as a readable, numbered page in `locale`. */
export async function LegalPage({
  page,
  document,
  locale,
}: {
  page: Extract<Page, 'terms' | 'privacy'>;
  document: LegalDocument;
  locale: Locale;
}) {
  const t = await getTranslations({ locale, namespace: 'marketing' });
  const format = await getFormatter({ locale });
  const updated = format.dateTime(new Date(`${document.updated}T12:00:00Z`), { dateStyle: 'long' });

  return (
    <MarketingPage page={page} locale={locale}>
      <article className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-14 sm:px-6 sm:py-20">
        <header className="flex flex-col gap-2">
          <h1 className="text-4xl font-semibold tracking-tight">{t(`meta.${page}.title`)}</h1>
          <p className="text-sm text-muted-foreground">{t('legal.updated', { date: updated })}</p>
        </header>
        <ol className="flex flex-col gap-8">
          {document[locale].map((section, index) => (
            <li key={section.heading} className="flex flex-col gap-3">
              <h2 className="text-xl font-semibold">
                {index + 1}. {section.heading}
              </h2>
              {section.paragraphs.map((paragraph) => (
                <p key={paragraph} className="leading-relaxed text-pretty">
                  {paragraph}
                </p>
              ))}
            </li>
          ))}
        </ol>
      </article>
    </MarketingPage>
  );
}
