'use client';

import { lockOrganizationRequestSchema, type PlatformOrganization } from '@billingsoft/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormError, TextAreaField } from '@/components/auth/form-parts';
import { BILLING_QUERY_KEY } from '@/components/platform/billing/billing-ui';
import { ORGANIZATIONS_QUERY_KEY } from '@/components/platform/organizations-list';
import { Button } from '@/components/ui/button';
import { platformApi } from '@/lib/api';
import { useMoment } from '@/lib/use-moment';
import { useSchemaSubmit } from '@/lib/use-schema-submit';
import { useSubmit } from '@/lib/use-submit';

/**
 * Locking an Organization that does not pay: it cannot issue until it is let in again, and its
 * documents and data stay available. An operator locks it by hand (when a transfer is not what the
 * customer said, after calling it) and lifts that lock; the lock the billing job puts for a
 * transfer not confirmed in time is lifted by confirming the payment. A partner's customers are
 * locked with their partner.
 */
export function AccountLockSection({ organization }: { organization: PlatformOrganization }) {
  const t = useTranslations('platform.form.lock');
  const moment = useMoment();
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const { lock } = organization;

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_QUERY_KEY });
    await queryClient.invalidateQueries({ queryKey: BILLING_QUERY_KEY });
  };
  const lockIt = useSchemaSubmit(lockOrganizationRequestSchema, async (values) => {
    await platformApi.lockOrganization(organization.id, values);
    setNote('');
    await refresh();
  });
  const unlock = useSubmit(async () => {
    await platformApi.unlockOrganization(organization.id);
    await refresh();
  });

  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-6">
      <h2 className="font-semibold">{t('title')}</h2>
      {lock ? (
        <div
          role="status"
          className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm"
        >
          <p className="font-medium">{t(`reason.${lock.reason}`, { date: moment(lock.at) })}</p>
          {lock.by && <p className="text-muted-foreground">{t('by', { by: lock.by })}</p>}
          {lock.note && <p>{lock.note}</p>}
          {lock.reason === 'overdue' ? (
            <p className="text-muted-foreground">{t('overdueHelp')}</p>
          ) : (
            <div>
              <Button
                variant="outline"
                onClick={() => void unlock.submit()}
                disabled={unlock.pending}
              >
                {unlock.pending && <Loader2 className="animate-spin" aria-hidden />}
                {t('unlock')}
              </Button>
            </div>
          )}
          <FormError error={unlock.error} />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t('open')}</p>
      )}
      {!lock && (
        <>
          <TextAreaField
            label={t('note')}
            hint={t('noteHelp')}
            rows={2}
            maxLength={500}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            error={lockIt.fieldErrors.note}
          />
          <FormError error={lockIt.error} />
          <div>
            <Button
              variant="destructive"
              onClick={() => void lockIt.submit(note.trim() ? { note } : {})}
              disabled={lockIt.pending}
            >
              {lockIt.pending && <Loader2 className="animate-spin" aria-hidden />}
              {t('lock')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
