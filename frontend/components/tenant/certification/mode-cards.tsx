'use client';

import type { CertificationMode } from '@billingsoft/shared';
import { Bot, Loader2, MapPinned } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { FormError } from '@/components/auth/form-parts';
import { useSetCertification } from '@/components/tenant/certification/use-certification';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useSubmit } from '@/lib/use-submit';

const MODE_ICONS = { guided: MapPinned, automated: Bot } as const;
/**
 * The two ways of completing the certification, as cards: the guided wizard, or BillingSoft doing
 * it all in DGII's portal. Choosing one starts the certification in it.
 */
export function ModeCards({ canStart }: { canStart: boolean }) {
  const t = useTranslations('tenant.certification.modes');
  const setCertification = useSetCertification();
  const { submit, pending, error } = useSubmit(async (mode: CertificationMode) => {
    setCertification(await api.startCertification(mode));
  });

  return (
    <div className="flex flex-col gap-3">
      <h3 className="font-semibold">{t('heading')}</h3>
      <div className="grid gap-4 md:grid-cols-2">
        {(['guided', 'automated'] as const).map((mode) => {
          const Icon = MODE_ICONS[mode];
          return (
            <article key={mode} className="flex flex-col gap-3 rounded-xl border bg-background p-4">
              <Icon aria-hidden className="size-6 text-primary" />
              <h4 className="font-semibold">{t(`${mode}.title`)}</h4>
              <p className="text-sm text-muted-foreground">{t(`${mode}.summary`)}</p>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {mode === 'guided'
                  ? (['signs', 'portal', 'control'] as const).map((point) => (
                      <li key={point}>{t(`guided.points.${point}`)}</li>
                    ))
                  : (['password', 'everything', 'resumes'] as const).map((point) => (
                      <li key={point}>{t(`automated.points.${point}`)}</li>
                    ))}
              </ul>
              <Button
                type="button"
                className="mt-auto h-11 self-start"
                variant={mode === 'guided' ? 'outline' : 'default'}
                disabled={pending || !canStart}
                onClick={() => void submit(mode)}
              >
                {pending && <Loader2 className="animate-spin" aria-hidden />}
                {t(`${mode}.choose`)}
              </Button>
            </article>
          );
        })}
      </div>
      <FormError error={error} />
    </div>
  );
}
