import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import { ContactForm } from '@/components/marketing/contact-form';
import { MarketingPage, PageIntro } from '@/components/marketing/marketing-page';
import { resolveLocale } from '@/lib/i18n';
import { metadataFor } from '@/lib/marketing-metadata';
import { marketingPath } from '@/lib/marketing-routes';

export const generateMetadata = metadataFor('contact');

export default async function ContactPage({ params }: PageProps<'/marketing/[locale]/contacto'>) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'marketing.contact' });
  const messages = await getMessages({ locale });

  return (
    <MarketingPage page="contact" locale={locale}>
      <PageIntro title={t('title')} lead={t('lead')} />
      <div className="mx-auto w-full max-w-3xl px-4 py-16 sm:px-6">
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
      </div>
    </MarketingPage>
  );
}
