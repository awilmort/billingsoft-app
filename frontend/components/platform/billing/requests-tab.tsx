'use client';

import type { BillingRequest } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  BILLING_QUERY_KEY,
  BillingTable,
  EmptyRow,
  Th,
} from '@/components/platform/billing/billing-ui';
import {
  ApproveTransferDialog,
  RejectTransferDialog,
} from '@/components/platform/billing/transfer-dialogs';
import { FormError } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { platformApi } from '@/lib/api';
import { formatPesos } from '@/lib/money';
import { ORGANIZATIONS_PATH } from '@/lib/platform-routes';
import { useMoment } from '@/lib/use-moment';

const COLUMNS = 4;

type TransferRequest = BillingRequest & { transfer: NonNullable<BillingRequest['transfer']> };

const isTransfer = (request: BillingRequest): request is TransferRequest =>
  request.kind === 'transfer' && !!request.transfer;

/**
 * What Organizations have asked BillingSoft that someone has to answer, oldest first: a custom plan
 * (assign it with the size and price, or decline it), to cancel a plan that is not on a card (end
 * it), or a transfer it says it made (find it in the bank, then confirm it, which records the
 * payment, or reject it, saying why). A plan or a cancellation opens the Organization, where the
 * answer is given; a transfer is answered here. Answering takes it off the list.
 */
export function RequestsTab() {
  const t = useTranslations('platform.billing.requests');
  const moment = useMoment();
  const [approving, setApproving] = useState<TransferRequest | null>(null);
  const [rejecting, setRejecting] = useState<TransferRequest | null>(null);
  const query = useQuery({
    queryKey: [...BILLING_QUERY_KEY, 'requests'],
    queryFn: platformApi.billingRequests,
  });
  const requests = query.data?.requests ?? [];

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t('description')}</p>
      <FormError error={query.error} />
      <BillingTable caption={t('caption')}>
        <thead className="border-b text-muted-foreground">
          <tr>
            <Th>{t('columns.organization')}</Th>
            <Th>{t('columns.request')}</Th>
            <Th>{t('columns.date')}</Th>
            <Th />
          </tr>
        </thead>
        <tbody className="divide-y">
          {query.isPending && <EmptyRow columns={COLUMNS}>{t('loading')}</EmptyRow>}
          {!query.isPending && requests.length === 0 && (
            <EmptyRow columns={COLUMNS}>{t('empty')}</EmptyRow>
          )}
          {requests.map((request) => (
            <tr key={request.transfer?.id ?? `${request.kind}-${request.organization.id}`}>
              <td className="px-4 py-3">
                <span className="block font-medium">{request.organization.razonSocial}</span>
                <span className="block text-xs text-muted-foreground">
                  {request.organization.rnc}
                </span>
              </td>
              <td className="px-4 py-3">
                {isTransfer(request)
                  ? t('transfer', {
                      amount: formatPesos(request.transfer.amount),
                      number: request.transfer.charge.number,
                      date: request.transfer.charge.dueDate.split('-').reverse().join('/'),
                    })
                  : request.kind === 'custom_plan'
                    ? t('customPlan', { count: request.transactions ?? 0 })
                    : t('cancellation')}
              </td>
              <td className="px-4 py-3 whitespace-nowrap">{moment(request.requestedAt)}</td>
              <td className="px-4 py-3 text-right">
                <span className="flex flex-wrap justify-end gap-2">
                  {isTransfer(request) && (
                    <>
                      <Button size="sm" onClick={() => setApproving(request)}>
                        {t('approve.action')}
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => setRejecting(request)}>
                        {t('reject.action')}
                      </Button>
                    </>
                  )}
                  <Button asChild variant="outline" size="sm">
                    <Link href={`${ORGANIZATIONS_PATH}/${request.organization.id}`}>
                      {isTransfer(request) ? t('open') : t('answer')}
                    </Link>
                  </Button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </BillingTable>
      {approving && (
        <ApproveTransferDialog request={approving} onClose={() => setApproving(null)} />
      )}
      {rejecting && <RejectTransferDialog request={rejecting} onClose={() => setRejecting(null)} />}
    </div>
  );
}
