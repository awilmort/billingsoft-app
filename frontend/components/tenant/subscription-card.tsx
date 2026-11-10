'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { SubscriptionSummary } from '@/components/subscription/subscription-summary';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';
import { SUBSCRIPTION_PATH } from '@/lib/tenant-routes';

export const SUBSCRIPTION_QUERY_KEY = ['subscription'] as const;

/**
 * The home's plan and usage card (`GET /api/subscription`): for those who manage the
 * Organization's settings, like the amounts it shows. Silent while loading or when it cannot be
 * read — the home does not depend on it.
 */
export function SubscriptionCard() {
  const t = useTranslations('subscription');
  const subscription = useQuery({ queryKey: SUBSCRIPTION_QUERY_KEY, queryFn: api.subscription });
  if (!subscription.data) return null;
  const current = subscription.data.subscription;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Link href={SUBSCRIPTION_PATH} className="underline-offset-4 hover:underline">
            {t('title')}
          </Link>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <SubscriptionSummary
          subscription={current}
          showAmounts={current.billedBy === 'billingsoft'}
        />
      </CardContent>
    </Card>
  );
}
