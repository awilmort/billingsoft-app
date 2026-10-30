'use client';

import type { CertificationMode } from '@billingsoft/shared';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { FormError } from '@/components/auth/form-parts';
import { useSetCertification } from '@/components/tenant/certification/use-certification';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useSubmit } from '@/lib/use-submit';

/** Offers the way of completing the certification other than the current one; nothing done is lost. */
export function SwitchMode({ current }: { current: CertificationMode }) {
  const t = useTranslations('tenant.certification.modes.switch');
  const target = current === 'guided' ? 'automated' : 'guided';
  const setCertification = useSetCertification();
  const { submit, pending, error } = useSubmit(async () => {
    setCertification(await api.setCertificationMode(target));
  });

  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-muted/30 p-4 text-sm">
      <p>{t(`${target}.description`)}</p>
      <Button
        type="button"
        variant="outline"
        className="self-start"
        disabled={pending}
        onClick={() => void submit()}
      >
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {t(`${target}.action`)}
      </Button>
      <FormError error={error} />
    </div>
  );
}
