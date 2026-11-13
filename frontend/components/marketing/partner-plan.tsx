'use client';

import type { Locale, PlansResponse } from '@billingsoft/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { CheckList, Section } from '@/components/marketing/section';
import { Button } from '@/components/ui/button';
import { marketingPath } from '@/lib/marketing-routes';
import { formatPesos } from '@/lib/money';

/**
 * The Partner plan, for software that issues e-CF for its own customers: its platform fee, what
 * its customers' plans cost it, and how to become one. Every number comes from the shared catalog,
 * the same the API tells partners.
 */
export function PartnerPlan({ locale, catalog }: { locale: Locale; catalog: PlansResponse }) {
  const t = useTranslations('marketing.pricing.partner');
  const tNames = useTranslations('plans.names');
  const { partnerPlan } = catalog;

  return (
    <Section id="socios" tone="card" eyebrow={t('eyebrow')} title={t('title')} lead={t('lead')}>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-6 rounded-2xl border bg-background p-6 sm:p-8">
          <div className="flex flex-col gap-1">
            <h3 className="text-sm font-medium text-muted-foreground">{t('feeLabel')}</h3>
            <p className="flex items-baseline gap-1">
              <span className="text-4xl font-semibold tracking-tight">
                {formatPesos(partnerPlan.price.monthly)}
              </span>
              <span className="text-muted-foreground">{t('perMonth')}</span>
            </p>
            <p className="text-sm text-muted-foreground">
              {t('billedAnnually', { amount: formatPesos(partnerPlan.price.annual) })}
            </p>
          </div>
          <CheckList
            items={[
              t('includes.api'),
              t('includes.provisioning'),
              t('includes.own', {
                users: partnerPlan.users,
                transactions: partnerPlan.transactions,
              }),
              t('includes.certification'),
            ]}
            className="border-t pt-6 text-sm"
          />
        </div>

        <div className="flex flex-col gap-4 rounded-2xl border bg-background p-6 sm:p-8">
          <h3 className="text-lg font-semibold">
            {t('customersTitle', { discount: catalog.partnerDiscountPercent })}
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full min-w-xs text-left text-sm">
              <thead className="border-b text-muted-foreground">
                <tr>
                  <th scope="col" className="py-3 pr-4 font-medium">
                    {t('columns.plan')}
                  </th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">
                    {t('columns.retail')}
                  </th>
                  <th scope="col" className="py-3 pl-4 text-right font-medium">
                    {t('columns.yours')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {catalog.plans.map(({ id, price, partnerPrice }) => (
                  <tr key={id}>
                    <th scope="row" className="py-3.5 pr-4 font-medium">
                      {tNames(id)}
                    </th>
                    <td className="px-4 py-3.5 text-right tabular-nums text-muted-foreground">
                      {formatPesos(price.monthly)}
                    </td>
                    <td className="py-3.5 pl-4 text-right font-medium tabular-nums">
                      {formatPesos(partnerPrice.monthly)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-pretty text-sm text-muted-foreground">{t('note')}</p>
          <Button asChild size="lg" className="mt-auto h-11 self-start">
            <Link href={marketingPath('contact', locale)}>{t('cta')}</Link>
          </Button>
        </div>
      </div>
    </Section>
  );
}
