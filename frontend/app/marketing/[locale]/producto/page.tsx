import type { DocumentStatus, Locale } from '@billingsoft/shared';
import {
  Building2,
  ChevronRight,
  CloudOff,
  FileCheck2,
  Inbox,
  KeyRound,
  Plug,
  QrCode,
  Send,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import { getMessages, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ApiSample } from '@/components/marketing/api-sample';
import { CtaBand } from '@/components/marketing/cta-band';
import { EcfTypeGrid } from '@/components/marketing/ecf-type-grid';
import { MarketingPage, PageIntro } from '@/components/marketing/marketing-page';
import { CheckList, CONTAINER, IconTile } from '@/components/marketing/section';
import { Badge } from '@/components/ui/badge';
import { DOCUMENT_STATUS_VARIANTS } from '@/lib/document-status';
import { resolveLocale } from '@/lib/i18n';
import { metadataFor } from '@/lib/marketing-metadata';
import { cn } from '@/lib/utils';

export const generateMetadata = metadataFor('product');

/** The page's sections, in order; each key is also its anchor (`/producto#integration`). */
const SECTIONS = [
  { key: 'documents', icon: FileCheck2 },
  { key: 'signature', icon: KeyRound },
  { key: 'transmission', icon: Send },
  { key: 'printing', icon: QrCode },
  { key: 'receiving', icon: Inbox },
  { key: 'contingency', icon: CloudOff },
  { key: 'integration', icon: Plug },
  { key: 'organizations', icon: Building2 },
  { key: 'security', icon: ShieldCheck },
] as const satisfies readonly { key: string; icon: LucideIcon }[];

type SectionKey = (typeof SECTIONS)[number]['key'];

/** The way to a DGII outcome: signed, in process, then one of the three answers. */
const STATUS_PATH: readonly DocumentStatus[] = ['signed', 'in_process'];
const OUTCOMES: readonly DocumentStatus[] = ['accepted', 'conditionally_accepted', 'rejected'];

export default async function ProductPage({ params }: PageProps<'/marketing/[locale]/producto'>) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'marketing.product' });
  const { sections } = (await getMessages({ locale })).marketing.product;

  /** What some sections show below their text. */
  const visuals: Partial<Record<SectionKey, ReactNode>> = {
    documents: <EcfTypeGrid locale={locale} />,
    transmission: <StatusPath locale={locale} />,
    integration: (
      <div className="max-w-3xl">
        <ApiSample locale={locale} />
      </div>
    ),
  };

  return (
    <MarketingPage page="product" locale={locale}>
      <PageIntro eyebrow={t('eyebrow')} title={t('title')} lead={t('lead')}>
        <nav aria-label={t('jumpTo')} className="pt-4">
          <ul className="flex flex-wrap gap-2">
            {SECTIONS.map(({ key }) => (
              <li key={key}>
                <a
                  href={`#${key}`}
                  className="inline-flex min-h-11 items-center rounded-full border bg-background px-4 text-sm font-medium outline-none hover:border-primary hover:text-primary-deep focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  {t(`sections.${key}.title`)}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </PageIntro>

      {SECTIONS.map(({ key, icon }, index) => (
        <section
          key={key}
          id={key}
          aria-labelledby={`${key}-title`}
          className={cn('scroll-mt-20 py-16 sm:py-20', index % 2 ? 'border-y bg-card' : '')}
        >
          <div className={cn(CONTAINER, 'flex flex-col gap-10')}>
            <div className="grid gap-8 lg:grid-cols-2 lg:gap-16">
              <div className="flex flex-col gap-4">
                <IconTile icon={icon} />
                <h2
                  id={`${key}-title`}
                  className="text-3xl font-semibold tracking-tight text-balance"
                >
                  {t(`sections.${key}.title`)}
                </h2>
                <p className="text-lg text-pretty text-muted-foreground">
                  {t(`sections.${key}.description`)}
                </p>
              </div>
              <CheckList
                // A section's points are whatever its catalog lists, in order (plain text).
                items={Object.values(sections[key].points)}
                className={cn(
                  'self-start rounded-2xl border p-6 sm:p-8',
                  index % 2 ? 'bg-background' : 'bg-card',
                )}
              />
            </div>
            {visuals[key]}
          </div>
        </section>
      ))}

      <CtaBand page="product" locale={locale} />
    </MarketingPage>
  );
}

/** The statuses a document goes through with the DGII, as the dashboard labels them. */
async function StatusPath({ locale }: { locale: Locale }) {
  const t = await getTranslations({ locale, namespace: 'ecf.statuses' });
  const badge = (status: DocumentStatus) => (
    <Badge variant={DOCUMENT_STATUS_VARIANTS[status]} className="px-3 py-1 text-sm">
      {t(status)}
    </Badge>
  );
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-card p-6">
      {STATUS_PATH.map((status) => (
        <span key={status} className="flex items-center gap-3">
          {badge(status)}
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
        </span>
      ))}
      <span className="flex flex-wrap gap-2">
        {OUTCOMES.map((status) => (
          <span key={status}>{badge(status)}</span>
        ))}
      </span>
    </div>
  );
}
