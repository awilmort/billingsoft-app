'use client';

import { isTransferCharge, type OwnCharge } from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { QueryStatus } from '@/components/tenant/billing/loading';
import {
  CHARGES_QUERY_KEY,
  TRANSFER_INSTRUCTIONS_QUERY_KEY,
} from '@/components/tenant/subscription/query-keys';
import { TransferInstructions } from '@/components/tenant/subscription/transfer-instructions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { goTo } from '@/lib/navigate';
import { useCalendarDate } from '@/lib/use-moment';
import { useConfirmationWindow } from '@/lib/use-confirmation-window';
import { useSubmit } from '@/lib/use-submit';

/**
 * What BillingSoft has charged the Organization, newest first, and what is still owed on each. Where
 * card payments are on, a charge with a balance can be paid right here; coming back from paying, the
 * list refreshes until HandyPay's confirmation arrives. A charge to pay by transfer can be reported
 * as paid once the money was sent: it then waits for an operator to confirm it, which the row says,
 * and says why when it was rejected.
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
              <ChargeRow
                key={charge.id}
                charge={charge}
                canPay={query.data.enabled}
                canTransfer={query.data.transferAvailable}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ChargeRow({
  charge,
  canPay,
  canTransfer,
}: {
  charge: OwnCharge;
  canPay: boolean;
  canTransfer: boolean;
}) {
  const t = useTranslations('subscription.charges');
  const calendarDate = useCalendarDate();
  const [reporting, setReporting] = useState(false);
  const pay = useSubmit(async () => goTo((await api.payOwnCharge(charge.id)).url));
  const refunded = charge.status === 'refunded';
  const owes = charge.balance > 0 && !refunded;
  const waiting = charge.transfer?.status === 'pending';
  const canReport = owes && canTransfer && isTransferCharge(charge.kind) && !waiting;

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-3">
      <div className="flex flex-col gap-0.5">
        <span className="font-medium">
          {charge.number} · {charge.kind === 'monthly' ? charge.period : t(`kind.${charge.kind}`)}
        </span>
        {charge.transfer?.status === 'rejected' && owes && (
          <span role="alert" className="text-sm text-destructive">
            {t('transfer.rejected', { reason: charge.transfer.reason ?? '' })}
          </span>
        )}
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
        {owes && canPay && charge.card && charge.card.fee > 0 && (
          <span className="text-sm text-muted-foreground">
            {t('cardNote', {
              total: formatPesos(charge.card.total),
              fee: formatPesos(charge.card.fee),
            })}
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        {charge.overdue && owes ? (
          <Badge variant="destructive">{t('overdue')}</Badge>
        ) : (
          <Badge variant={refunded ? 'neutral' : owes ? 'warning' : 'success'}>
            {t(`status.${charge.status}`)}
          </Badge>
        )}
        {waiting && owes && <Badge variant="warning">{t('transfer.pending')}</Badge>}
        {canReport && (
          <Button size="sm" variant="outline" onClick={() => setReporting(true)}>
            {t('transfer.report')}
          </Button>
        )}
        {owes && canPay && (
          <Button size="sm" onClick={() => void pay.submit()} disabled={pay.pending}>
            {pay.pending && <Loader2 className="animate-spin" aria-hidden />}
            {t('pay')}
          </Button>
        )}
      </div>
      {reporting && <ReportTransferDialog charge={charge} onClose={() => setReporting(false)} />}
      {pay.error != null && (
        <div className="basis-full">
          <FormError error={pay.error} />
        </div>
      )}
    </li>
  );
}

/**
 * Says a charge was paid by transfer: where the money and the receipt go, and the button that tells
 * BillingSoft to look for it. Nothing is changed until an operator confirms it in the bank.
 */
function ReportTransferDialog({ charge, onClose }: { charge: OwnCharge; onClose: () => void }) {
  const t = useTranslations('subscription.transfer');
  const queryClient = useQueryClient();
  const instructions = useQuery({
    queryKey: TRANSFER_INSTRUCTIONS_QUERY_KEY,
    queryFn: api.transferInstructions,
  });
  const report = useSubmit(async () => {
    await api.reportTransfer(charge.id);
    await queryClient.invalidateQueries({ queryKey: CHARGES_QUERY_KEY });
    onClose();
  });

  return (
    <Dialog open onOpenChange={(open) => !open && !report.pending && onClose()}>
      <DialogContent
        title={t('reportTitle')}
        description={t('reportHelp', {
          amount: formatPesos(charge.balance),
          number: charge.number,
        })}
        closeLabel={t('close')}
      >
        {instructions.data ? (
          <TransferInstructions data={instructions.data} />
        ) : (
          <QueryStatus isPending={instructions.isPending} error={instructions.error} />
        )}
        <FormError error={report.error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={report.pending}>
            {t('cancel')}
          </Button>
          <Button
            disabled={report.pending || !instructions.data}
            onClick={() => void report.submit()}
          >
            {report.pending && <Loader2 className="animate-spin" aria-hidden />}
            {t('reportDone')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
