import {
  Archive,
  ArrowRight,
  Building2,
  CloudOff,
  Code,
  FileCheck2,
  Inbox,
  KeyRound,
  LockKeyhole,
  QrCode,
  ScrollText,
  Send,
  ShieldCheck,
  Smartphone,
  Store,
  UserCog,
} from 'lucide-react';
import { TRIAL_DAYS } from '@billingsoft/shared';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ApiSample } from '@/components/marketing/api-sample';
import { CtaBand } from '@/components/marketing/cta-band';
import { EcfTypeGrid } from '@/components/marketing/ecf-type-grid';
import { Faq } from '@/components/marketing/faq';
import { InvoicePreview } from '@/components/marketing/invoice-preview';
import { MarketingPage } from '@/components/marketing/marketing-page';
import { CheckList, CONTAINER, Eyebrow, IconTile, Section } from '@/components/marketing/section';
import { Button } from '@/components/ui/button';
import { API_DOCS_URL } from '@/lib/api-docs';
import { resolveLocale } from '@/lib/i18n';
import { metadataFor } from '@/lib/marketing-metadata';
import { marketingPath } from '@/lib/marketing-routes';
import { cn } from '@/lib/utils';

export const generateMetadata = metadataFor('home');

const HIGHLIGHTS = ['types', 'schemas', 'support'] as const;

const FEATURES = [
  { key: 'issue', icon: FileCheck2 },
  { key: 'signature', icon: KeyRound },
  { key: 'transmission', icon: Send },
  { key: 'printing', icon: QrCode },
  { key: 'receiving', icon: Inbox },
  { key: 'contingency', icon: CloudOff },
] as const;

const STEPS = ['setup', 'issue', 'submit', 'track'] as const;

const API_POINTS = ['keys', 'idempotency', 'webhooks', 'docs'] as const;

const SECURITY = [
  { key: 'custody', icon: LockKeyhole },
  { key: 'isolation', icon: ShieldCheck },
  { key: 'roles', icon: UserCog },
  { key: 'twoFactor', icon: Smartphone },
  { key: 'audit', icon: ScrollText },
  { key: 'retention', icon: Archive },
] as const;

const FAQ = ['what', 'start', 'system', 'offline', 'consumer', 'price'] as const;

export default async function MarketingHomePage({ params }: PageProps<'/marketing/[locale]'>) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'marketing.home' });

  /** Who BillingSoft is for, and where each reads on. */
  const audiences = [
    { key: 'business', icon: Store, href: marketingPath('product', locale) },
    { key: 'integrators', icon: Code, href: `${marketingPath('product', locale)}#integration` },
    { key: 'firms', icon: Building2, href: marketingPath('pricing', locale) },
  ] as const;

  return (
    <MarketingPage page="home" locale={locale}>
      <section className="relative overflow-hidden border-b bg-card">
        <div
          aria-hidden
          className="absolute -top-40 -left-40 hidden size-[28rem] leaf bg-background lg:block"
        />
        <div
          className={cn(
            CONTAINER,
            'relative grid items-center gap-14 py-16 sm:py-20 lg:grid-cols-[1.1fr_1fr] lg:py-28',
          )}
        >
          <div className="flex flex-col gap-6">
            <Eyebrow>{t('eyebrow')}</Eyebrow>
            <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
              {t('title')}
            </h1>
            <p className="max-w-xl text-lg text-pretty text-muted-foreground">{t('lead')}</p>
            <div className="flex flex-wrap gap-3">
              <Button asChild size="lg" className="h-12 px-6">
                <Link href={marketingPath('trial', locale)}>
                  {t('primaryCta', { days: TRIAL_DAYS })}
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline" className="h-12 px-6">
                <Link href={marketingPath('product', locale)}>
                  {t('secondaryCta')}
                  <ArrowRight aria-hidden />
                </Link>
              </Button>
            </div>
            <CheckList
              items={HIGHLIGHTS.map((highlight) => t(`highlights.${highlight}`))}
              className="gap-2 pt-2 text-sm font-medium sm:flex-row sm:flex-wrap sm:gap-x-6"
            />
          </div>
          <InvoicePreview locale={locale} />
        </div>
      </section>

      <Section eyebrow={t('types.eyebrow')} title={t('types.title')} lead={t('types.lead')}>
        <EcfTypeGrid locale={locale} />
      </Section>

      <Section
        tone="card"
        eyebrow={t('features.eyebrow')}
        title={t('features.title')}
        lead={t('features.lead')}
      >
        <ul className="grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map(({ key, icon }) => (
            <li key={key} className="flex flex-col gap-3">
              <IconTile icon={icon} />
              <h3 className="text-lg font-semibold">{t(`features.items.${key}.title`)}</h3>
              <p className="text-pretty text-muted-foreground">
                {t(`features.items.${key}.description`)}
              </p>
            </li>
          ))}
        </ul>
      </Section>

      <Section eyebrow={t('steps.eyebrow')} title={t('steps.title')} lead={t('steps.lead')}>
        <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((step, index) => (
            <li key={step} className="flex flex-col gap-3 rounded-2xl border bg-card p-6 shadow-xs">
              <span
                aria-hidden
                className="flex size-10 items-center justify-center leaf-tile bg-primary font-semibold text-primary-foreground"
              >
                {index + 1}
              </span>
              <h3 className="text-lg font-semibold">{t(`steps.items.${step}.title`)}</h3>
              <p className="text-sm text-pretty text-muted-foreground">
                {t(`steps.items.${step}.description`)}
              </p>
            </li>
          ))}
        </ol>
      </Section>

      <Section tone="card" eyebrow={t('audiences.eyebrow')} title={t('audiences.title')}>
        <ul className="grid gap-4 md:grid-cols-3">
          {audiences.map(({ key, icon, href }) => (
            <li
              key={key}
              className="flex flex-col gap-4 rounded-2xl border bg-background p-6 sm:p-8"
            >
              <IconTile icon={icon} />
              <h3 className="text-xl font-semibold">{t(`audiences.items.${key}.title`)}</h3>
              <p className="flex-1 text-pretty text-muted-foreground">
                {t(`audiences.items.${key}.description`)}
              </p>
              <Link
                href={href}
                className="inline-flex min-h-11 items-center gap-1.5 self-start font-medium text-primary-deep underline-offset-4 hover:underline"
              >
                {t(`audiences.items.${key}.link`)}
                <ArrowRight className="size-4" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </Section>

      <Section eyebrow={t('api.eyebrow')} title={t('api.title')} lead={t('api.lead')}>
        <div className="grid items-start gap-10 lg:grid-cols-[1fr_1.25fr]">
          <div className="flex flex-col gap-8">
            <CheckList items={API_POINTS.map((point) => t(`api.points.${point}`))} />
            <Button asChild variant="outline" size="lg" className="h-12 self-start">
              <a href={API_DOCS_URL}>
                {t('api.docs')}
                <ArrowRight aria-hidden />
              </a>
            </Button>
          </div>
          <ApiSample locale={locale} />
        </div>
      </Section>

      <Section
        tone="inverse"
        eyebrow={t('security.eyebrow')}
        title={t('security.title')}
        lead={t('security.lead')}
      >
        <ul className="grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
          {SECURITY.map(({ key, icon }) => (
            <li key={key} className="flex gap-4">
              <IconTile icon={icon} inverse />
              <div className="flex flex-col gap-1">
                <h3 className="font-semibold">{t(`security.items.${key}.title`)}</h3>
                <p className="text-sm text-pretty text-inverse-muted-foreground">
                  {t(`security.items.${key}.description`)}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      <Faq items={FAQ} locale={locale} />

      <CtaBand page="home" locale={locale} />
    </MarketingPage>
  );
}
