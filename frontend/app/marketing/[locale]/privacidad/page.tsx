import { LegalPage } from '@/components/marketing/legal-page';
import { PRIVACY_POLICY } from '@/content/legal/privacy';
import { resolveLocale } from '@/lib/i18n';
import { metadataFor } from '@/lib/marketing-metadata';

export const generateMetadata = metadataFor('privacy');

export default async function PrivacyPage({ params }: PageProps<'/marketing/[locale]/privacidad'>) {
  const locale = resolveLocale((await params).locale);
  return <LegalPage page="privacy" document={PRIVACY_POLICY} locale={locale} />;
}
