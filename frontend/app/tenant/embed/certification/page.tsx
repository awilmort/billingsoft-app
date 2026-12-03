import { embedOriginSchema } from '@billingsoft/shared';
import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import { CertificationEmbed } from '@/components/embed/certification-embed';
import { resolveLocale } from '@/lib/i18n';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * The page's title is its own, not the dashboard's `… · BillingSoft`: this page never names the
 * product (it is shown to a partner's customers, as a frame or as a page of its own).
 */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: SearchParams;
}): Promise<Metadata> {
  const locale = resolveLocale((await searchParams).lang);
  const t = await getTranslations({ locale, namespace: 'embed' });
  return { title: { absolute: t('title') } };
}

/**
 * The embeddable certification component (BILLINGSOFT_ARCHITECTURE.md §6.5), opened from the URL
 * the partner's server got from `POST /v1/certification/sessions`. `lang` is the session's language
 * (the dashboard's cookie is no business of a customer who never signed in here) and `origin` the
 * page that frames this one. It sits outside the dashboard's shell: no session, no navigation.
 */
export default async function EmbedCertificationPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const { lang, origin } = await searchParams;
  const locale = resolveLocale(lang);
  const framing = embedOriginSchema.safeParse(origin);
  return (
    <NextIntlClientProvider locale={locale} messages={await getMessages({ locale })}>
      <CertificationEmbed origin={framing.success ? framing.data : undefined} locale={locale} />
    </NextIntlClientProvider>
  );
}
