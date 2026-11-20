'use client';

import type { OwnCharge } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { FormError } from '@/components/auth/form-parts';
import { QueryStatus } from '@/components/tenant/billing/loading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { goTo } from '@/lib/navigate';
import { useCalendarDate } from '@/lib/use-moment';
import { useConfirmationWindow } from '@/lib/use-confirmation-window';
import { useSubmit } from '@/lib/use-submit';

const CHARGES_QUERY_KEY = ['subscription', 'charges'] as const;

/**
 * What BillingSoft has charged the Organization, newest first, and what is still owed on each. Where
 * card payments are on, a charge with a balance can be paid right here; coming back from paying, the
 * list refreshes until HandyPay's confirmation arrives.
 */
export function OwnCharges() {
  const t = useTranslations('subscription.charges');
  const params = useSearchParams();
  const paid = params.get('pago') === 'ok';
  const confirming = useConfirmationWindow();
  const query = useQuery({
    queryKey: CHARGES_QUERY_KEY,
    queryFn: api.ownCharges,
    refetchInterval: (state) =>
      paid && confirming && state.state.data?.charges.some((charge) => charge.balance > 0)
        ? 2_000
        : false,
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {!query.data && <QueryStatus isPending={query.isPending} error={query.error} />}
        {paid && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('paidReturn')}
          </p>
        )}
        {query.data && query.data.charges.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        )}
        {query.data && query.data.charges.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {query.data.charges.map((charge) => (
              <ChargeRow key={charge.id} charge={charge} canPay={query.data.enabled} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ChargeRow({ charge, canPay }: { charge: OwnCharge; canPay: boolean }) {
  const t = useTranslations('subscription.charges');
  const calendarDate = useCalendarDate();
  const pay = useSubmit(async () => goTo((await api.payOwnCharge(charge.id)).url));
  const refunded = charge.status === 'refunded';
  const owes = charge.balance > 0 && !refunded;

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-3">
      <div className="flex flex-col gap-0.5">
        <span className="font-medium">
          {charge.number} · {charge.kind === 'monthly' ? charge.period : t(`kind.${charge.kind}`)}
        </span>
        <span className="text-sm text-muted-foreground">
          {refunded
            ? t('refundedNote')
            : owes
              ? t('balance', { amount: formatPesos(charge.balance) })
              : t('settled')}
          {' · '}
          {t('total', { amount: formatPesos(charge.total) })}
          {owes && ` · ${t('due', { date: calendarDate(charge.dueDate) })}`}
        </span>
      </div>
      <div className="flex items-center gap-2">
        {charge.overdue && owes ? (
          <Badge variant="destructive">{t('overdue')}</Badge>
        ) : (
          <Badge variant={refunded ? 'neutral' : owes ? 'warning' : 'success'}>
            {t(`status.${charge.status}`)}
          </Badge>
        )}
        {owes && canPay && (
          <Button size="sm" onClick={() => void pay.submit()} disabled={pay.pending}>
            {pay.pending && <Loader2 className="animate-spin" aria-hidden />}
            {t('pay')}
          </Button>
        )}
      </div>
      {pay.error != null && (
        <div className="basis-full">
          <FormError error={pay.error} />
        </div>
      )}
    </li>
  );
}
