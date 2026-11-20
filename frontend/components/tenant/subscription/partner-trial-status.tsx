'use client';

import {
  PARTNER_TRIAL_MAX_DOCUMENTS,
  PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT,
  PARTNER_TRIAL_MAX_TENANTS,
  type Subscription,
} from '@billingsoft/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Ban, Hourglass, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { SUBSCRIPTION_QUERY_KEY } from '@/components/tenant/subscription-card';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { useMoment } from '@/lib/use-moment';
import { useSubmit } from '@/lib/use-submit';
import { cn } from '@/lib/utils';

/**
 * Where an Organization stands on a partner's trial: the partner's own (its limits, what it has
 * used, and the way to end it by starting to pay), or the trial its customers share with it. When
 * the trial ends unpaid, both are locked, and say whose to end.
 */
export function PartnerTrialStatus({ subscription }: { subscription: Subscription }) {
  const t = useTranslations('subscription.partnerTrial');
  const moment = useMoment();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const { partnerTrial, status, trialEndsAt } = subscription;
  const start = useSubmit(async () => {
    await api.startPaying();
    setConfirming(false);
    await queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_QUERY_KEY });
  });
  // Its customers only certify: they never see this page, so it is the partner's alone.
  if (partnerTrial?.role !== 'partner') return null;

  const locked = status === 'locked';
  const kind = locked ? 'lockedPartner' : 'partner';
  const Icon = locked ? Ban : Hourglass;

  return (
    <section
      role={locked ? 'alert' : 'status'}
      className={cn(
        'flex gap-3 rounded-xl border p-4 text-sm',
        locked ? 'border-destructive/40 bg-destructive/5' : 'bg-card',
      )}
    >
      <Icon className={cn('mt-0.5 size-5 shrink-0', locked && 'text-destructive')} aria-hidden />
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold">{t(`${kind}.title`)}</h2>
          <p className="text-muted-foreground">
            {t(`${kind}.body`, {
              date: trialEndsAt ? moment(trialEndsAt) : '',
              tenants: PARTNER_TRIAL_MAX_TENANTS,
              documents: PARTNER_TRIAL_MAX_DOCUMENTS,
              perTenant: PARTNER_TRIAL_MAX_DOCUMENTS_PER_TENANT,
              usedTenants: partnerTrial.tenants ?? 0,
              usedDocuments: partnerTrial.documents ?? 0,
            })}
          </p>
        </div>
        <div className="flex flex-col items-start gap-1">
          <Button onClick={() => setConfirming(true)}>{t('startPaying')}</Button>
          <p className="text-xs text-muted-foreground">{t('startPayingHelp')}</p>
        </div>
      </div>

      <Dialog
        open={confirming}
        onOpenChange={(open) => !open && !start.pending && setConfirming(false)}
      >
        <DialogContent
          title={t('startTitle')}
          description={t('startPayingHelp')}
          closeLabel={t('close')}
        >
          <FormError error={start.error} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={start.pending}>
              {t('cancel')}
            </Button>
            <Button onClick={() => void start.submit()} disabled={start.pending}>
              {start.pending && <Loader2 className="animate-spin" aria-hidden />}
              {t('startConfirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
