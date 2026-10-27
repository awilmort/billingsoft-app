import { LegalPage } from '@/components/marketing/legal-page';
import { TERMS_OF_SERVICE } from '@/content/legal/terms';
import { resolveLocale } from '@/lib/i18n';
import { metadataFor } from '@/lib/marketing-metadata';

export const generateMetadata = metadataFor('terms');

export default async function TermsPage({ params }: PageProps<'/marketing/[locale]/terminos'>) {
  const locale = resolveLocale((await params).locale);
  return <LegalPage page="terms" document={TERMS_OF_SERVICE} locale={locale} />;
}
