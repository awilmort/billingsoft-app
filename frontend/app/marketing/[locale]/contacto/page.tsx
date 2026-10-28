import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import { ContactForm } from '@/components/marketing/contact-form';
import { MarketingPage, PageIntro } from '@/components/marketing/marketing-page';
import { CheckList, CONTAINER } from '@/components/marketing/section';
import { resolveLocale } from '@/lib/i18n';
import { metadataFor } from '@/lib/marketing-metadata';
import { marketingPath } from '@/lib/marketing-routes';
import { cn } from '@/lib/utils';

export const generateMetadata = metadataFor('contact');

const NEXT_STEPS = ['reply', 'demo', 'proposal'] as const;
const INCLUDE = ['volume', 'system', 'organizations'] as const;

export default async function ContactPage({ params }: PageProps<'/marketing/[locale]/contacto'>) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'marketing.contact' });
  const page = await getTranslations({ locale, namespace: 'marketing.contactPage' });
  const messages = await getMessages({ locale });

  return (
    <MarketingPage page="contact" locale={locale}>
      <PageIntro eyebrow={t('eyebrow')} title={t('title')} lead={t('lead')} />
      <div
        className={cn(CONTAINER, 'grid items-start gap-12 py-16 sm:py-20 lg:grid-cols-[1.4fr_1fr]')}
      >
        {/* Only the strings the form uses travel to the browser. */}
        <NextIntlClientProvider
          locale={locale}
          messages={{
            common: messages.common,
            marketing: { contact: messages.marketing.contact },
          }}
        >
          <ContactForm privacyHref={marketingPath('privacy', locale)} />
        </NextIntlClientProvider>

        <aside className="flex flex-col gap-10">
          <section className="flex flex-col gap-5">
            <h2 className="text-xl font-semibold">{page('nextTitle')}</h2>
            <ol className="flex flex-col gap-5">
              {NEXT_STEPS.map((step, index) => (
                <li key={step} className="flex gap-4">
                  <span
                    aria-hidden
                    className="flex size-9 shrink-0 items-center justify-center leaf-tile bg-primary text-sm font-semibold text-primary-foreground"
                  >
                    {index + 1}
                  </span>
                  <div className="flex flex-col gap-1">
                    <h3 className="font-semibold">{page(`next.${step}.title`)}</h3>
                    <p className="text-sm text-muted-foreground">
                      {page(`next.${step}.description`)}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
          <section className="flex flex-col gap-4 rounded-2xl border bg-card p-6">
            <h2 className="font-semibold">{page('includeTitle')}</h2>
            <CheckList items={INCLUDE.map((item) => page(`include.${item}`))} className="text-sm" />
          </section>
        </aside>
      </div>
    </MarketingPage>
  );
}
