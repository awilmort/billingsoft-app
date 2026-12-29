'use client';

import type { OrganizationProvider } from '@billingsoft/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { QueryStatus } from '@/components/tenant/billing/loading';
import {
  PAYMENT_METHOD_QUERY_KEY,
  PROVIDER_QUERY_KEY,
} from '@/components/tenant/subscription/query-keys';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { useMoment } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';

type Request = OrganizationProvider['requests'][number];
/** What the owner is about to confirm. */
type Decision = { kind: 'approve'; request: Request } | { kind: 'unlink'; provider: string };

/**
 * The provider (a partner's software) that manages the Organization, and those that ask to: its
 * owner approves or rejects a request, and can end the link. Shown only when there is either.
 */
export function ProviderLink() {
  const t = useTranslations('subscription.provider');
  const moment = useMoment();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: PROVIDER_QUERY_KEY, queryFn: api.provider });
  const [decision, setDecision] = useState<Decision | null>(null);
  const refresh = () =>
    Promise.all(
      [PROVIDER_QUERY_KEY, SUBSCRIPTION_QUERY_KEY, PAYMENT_METHOD_QUERY_KEY].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
  const confirm = useSubmit(async () => {
    if (decision?.kind === 'approve') await api.approveProvider(decision.request.id);
    else await api.unlinkProvider();
    setDecision(null);
    await refresh();
  });
  const reject = useSubmit(async (id: string) => {
    await api.rejectProvider(id);
    await refresh();
  });

  if (!query.data) {
    return query.error ? <QueryStatus isPending={false} error={query.error} /> : null;
  }
  const { provider, requests, paidThrough, usesApi, canDecide } = query.data;
  if (!provider && requests.length === 0) return null;
  const approving = decision?.kind === 'approve';

  return (
    <Card id="proveedor">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {provider && (
          <>
            <p className="text-sm text-muted-foreground">
              {t('linked', { provider: provider.name, date: moment(provider.since) })}
            </p>
            {canDecide && (
              <div>
                <Button
                  variant="outline"
                  onClick={() => setDecision({ kind: 'unlink', provider: provider.name })}
                >
                  {t('unlink')}
                </Button>
              </div>
            )}
          </>
        )}
        {requests.map((request) => (
          <div key={request.id} className="flex flex-col gap-3">
            <p className="text-sm">
              {t('asks', { provider: request.provider, date: moment(request.expiresAt) })}
            </p>
            {canDecide ? (
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setDecision({ kind: 'approve', request })}>
                  {t('review')}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => void reject.submit(request.id)}
                  disabled={reject.pending}
                >
                  {t('reject')}
                </Button>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t('ownerOnly')}</p>
            )}
          </div>
        ))}
        <FormError error={reject.error} />
      </CardContent>
      <Dialog
        open={decision !== null}
        onOpenChange={(next) => !next && !confirm.pending && setDecision(null)}
      >
        {decision && (
          <DialogContent
            title={
              decision.kind === 'approve'
                ? t('approveTitle', { provider: decision.request.provider })
                : t('unlinkTitle', { provider: decision.provider })
            }
            description={t(approving ? 'approveHelp' : 'unlinkHelp')}
            closeLabel={t('close')}
          >
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {approving ? (
                <>
                  <li>{t('points.issues')}</li>
                  <li>{t('points.keeps')}</li>
                  <li>
                    {paidThrough
                      ? t('points.paidThrough', { date: moment(paidThrough) })
                      : t('points.pays')}
                  </li>
                  {usesApi && <li>{t('points.api')}</li>}
                </>
              ) : (
                <>
                  <li>{t('points.stops')}</li>
                  <li>{t('points.keepsAll')}</li>
                  <li>{t('points.payAgain')}</li>
                </>
              )}
            </ul>
            <FormError error={confirm.error} />
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setDecision(null)}
                disabled={confirm.pending}
              >
                {t('back')}
              </Button>
              <Button
                variant={approving ? 'default' : 'destructive'}
                onClick={() => void confirm.submit()}
                disabled={confirm.pending}
              >
                {confirm.pending && <Loader2 className="animate-spin" aria-hidden />}
                {t(approving ? 'approve' : 'unlinkConfirm')}
              </Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </Card>
  );
}
