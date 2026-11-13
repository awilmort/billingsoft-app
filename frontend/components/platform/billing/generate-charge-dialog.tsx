'use client';

import type { GenerateChargeResponse } from '@billingsoft/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormError, FormField, SelectField } from '@/components/auth/form-parts';
import { ORGANIZATIONS_QUERY_KEY } from '@/components/platform/organizations-list';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { platformApi } from '@/lib/api';
import { useSubmit } from '@/lib/use-submit';
import { currentPeriod, previousPeriod } from './billing-ui';

/** Creates the charge of a month that has ended for one Organization, by hand. */
export function GenerateChargeDialog({
  open,
  onClose,
  onGenerated,
}: {
  open: boolean;
  onClose: () => void;
  onGenerated: (response: GenerateChargeResponse) => void;
}) {
  const t = useTranslations('platform.billing.generate');
  const tCommon = useTranslations('platform.billing.common');
  const organizations = useQuery({
    queryKey: ORGANIZATIONS_QUERY_KEY,
    queryFn: platformApi.organizations,
    enabled: open,
  });
  const [organizationId, setOrganizationId] = useState('');
  const [period, setPeriod] = useState(() => previousPeriod(currentPeriod()));
  const { submit, pending, error, fieldErrors } = useSubmit(async () => {
    onGenerated(await platformApi.generateCharge({ organizationId, period }));
  });

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    await submit();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !pending && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('description')}
        closeLabel={tCommon('close')}
      >
        <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
          <SelectField
            label={t('organization')}
            value={organizationId}
            onChange={(event) => setOrganizationId(event.target.value)}
            options={[
              { value: '', label: t('choose') },
              ...(organizations.data?.organizations.map((organization) => ({
                value: organization.id,
                label: `${organization.razonSocial} (${organization.rnc})`,
              })) ?? []),
            ]}
            error={fieldErrors.organizationId}
            required
          />
          <FormField
            label={t('month')}
            type="month"
            max={previousPeriod(currentPeriod())}
            value={period}
            onChange={(event) => setPeriod(event.target.value)}
            error={fieldErrors.period}
            required
          />
          <FormError error={error ?? organizations.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={pending || !organizationId || !period}>
              {pending && <Loader2 className="animate-spin" aria-hidden />}
              {t('submit')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
