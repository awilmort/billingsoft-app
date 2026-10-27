import { Building2, FileCheck2, KeyRound, Plug, Send, ShieldCheck } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { MarketingPage, PageIntro } from '@/components/marketing/marketing-page';
import { resolveLocale } from '@/lib/i18n';
import { metadataFor } from '@/lib/marketing-metadata';

export const generateMetadata = metadataFor('product');

const SECTIONS = [
  { key: 'documents', icon: FileCheck2 },
  { key: 'signature', icon: KeyRound },
  { key: 'transmission', icon: Send },
  { key: 'integration', icon: Plug },
  { key: 'organizations', icon: Building2 },
  { key: 'security', icon: ShieldCheck },
] as const;

export default async function ProductPage({ params }: PageProps<'/marketing/[locale]/producto'>) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'marketing.product' });

  return (
    <MarketingPage page="product" locale={locale}>
      <PageIntro title={t('title')} lead={t('lead')} />
      <ul className="mx-auto grid w-full max-w-6xl gap-4 px-4 py-16 sm:px-6 md:grid-cols-2">
        {SECTIONS.map(({ key, icon: Icon }) => (
          <li key={key} className="flex gap-4 rounded-xl border bg-card p-6 shadow-sm">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-primary">
              <Icon className="size-5" aria-hidden />
            </span>
            <div className="flex flex-col gap-2">
              <h2 className="font-semibold">{t(`sections.${key}.title`)}</h2>
              <p className="text-sm text-muted-foreground">{t(`sections.${key}.description`)}</p>
            </div>
          </li>
        ))}
      </ul>
    </MarketingPage>
  );
}
