import type { Locale } from '@billingsoft/shared';
import { ChevronDown } from 'lucide-react';
import type { Messages } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Section, type SectionTone } from '@/components/marketing/section';

export type FaqItem = keyof Messages['marketing']['faq']['items'];

/**
 * Frequently asked questions, each a native disclosure: readable without JavaScript and by search
 * engines, since the answers are in the page.
 */
export async function Faq({
  items,
  locale,
  tone,
}: {
  items: readonly FaqItem[];
  locale: Locale;
  tone?: SectionTone;
}) {
  const t = await getTranslations({ locale, namespace: 'marketing.faq' });
  return (
    <Section id="preguntas" tone={tone} eyebrow={t('eyebrow')} title={t('title')}>
      <div className="max-w-3xl divide-y rounded-2xl border bg-card">
        {items.map((item) => (
          <details key={item} className="group px-5 sm:px-6">
            <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 py-4 font-semibold outline-none focus-visible:underline [&::-webkit-details-marker]:hidden">
              {t(`items.${item}.question`)}
              <ChevronDown
                className="size-5 shrink-0 text-primary transition-transform group-open:rotate-180"
                aria-hidden
              />
            </summary>
            <p className="pb-5 text-pretty text-muted-foreground">{t(`items.${item}.answer`)}</p>
          </details>
        ))}
      </div>
    </Section>
  );
}
