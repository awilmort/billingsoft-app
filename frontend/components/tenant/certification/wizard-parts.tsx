'use client';

import type { CertificationStage, ConfirmationKey } from '@billingsoft/shared';
import { Check, Copy, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { FormError } from '@/components/auth/form-parts';
import { useSetCertification } from '@/components/tenant/certification/use-certification';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useSubmit } from '@/lib/use-submit';

/** The steps of a stage, in order. */
export function Steps({ children }: { children: ReactNode }) {
  return <ol className="flex flex-col gap-5">{children}</ol>;
}

/**
 * One step: what to do, and where. `here` is what BillingSoft does for the Organization; `portal`
 * is what only it can do in DGII's portal (the Oficina Virtual).
 */
export function Step({
  number,
  where,
  title,
  done = false,
  children,
}: {
  number: number;
  where: 'here' | 'portal';
  title: string;
  done?: boolean;
  children?: ReactNode;
}) {
  const t = useTranslations('tenant.certification.where');
  return (
    <li className="flex gap-4">
      <span
        aria-hidden
        className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border text-sm font-medium ${
          done ? 'border-success bg-success text-white' : 'bg-card'
        }`}
      >
        {done ? <Check className="size-4" /> : number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-medium">{title}</h3>
          <Badge variant={where === 'here' ? 'success' : 'warning'}>{t(where)}</Badge>
          {done && <span className="sr-only">{t('stepDone')}</span>}
        </div>
        <div className="flex flex-col gap-3 text-sm text-muted-foreground">{children}</div>
      </div>
    </li>
  );
}

/** A value the Organization types into DGII's portal, with a button to copy it. */
export function CopyValue({ label, value }: { label: string; value: string }) {
  const t = useTranslations('tenant.certification');
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The value is on screen: it can still be selected and copied by hand.
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-card p-3">
      <span className="min-w-40 text-muted-foreground">{label}</span>
      <code className="min-w-0 flex-1 break-all text-foreground">{value}</code>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void copy()}
        aria-label={t('copyValue', { label })}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        {copied ? t('copied') : t('copy')}
      </Button>
    </div>
  );
}

/** Values to enter in a DGII form, one per line. */
export function CopyValues({ values }: { values: [label: string, value: string][] }) {
  return (
    <div className="flex flex-col gap-2">
      {values.map(([label, value]) => (
        <CopyValue key={label} label={label} value={value} />
      ))}
    </div>
  );
}

/**
 * What only the Organization can say it did in DGII's portal. BillingSoft cannot see the portal, so
 * it asks, and remembers; the Organization can take it back.
 */
export function ConfirmStep({
  confirmationKey,
  done,
  label,
}: {
  confirmationKey: ConfirmationKey;
  done: boolean;
  label: string;
}) {
  const t = useTranslations('tenant.certification.confirm');
  const setCertification = useSetCertification();
  const { submit, pending, error } = useSubmit(async (value: boolean) => {
    setCertification(await api.confirmCertificationStep(confirmationKey, value));
  });

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        {done ? (
          <>
            <span className="inline-flex items-center gap-1 font-medium text-success">
              <Check className="size-4" aria-hidden />
              {label}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => void submit(false)}
            >
              {t('undo')}
            </Button>
          </>
        ) : (
          <Button type="button" disabled={pending} onClick={() => void submit(true)}>
            {pending && <Loader2 className="animate-spin" aria-hidden />}
            {label}
          </Button>
        )}
      </div>
      <FormError error={error} />
    </div>
  );
}

/**
 * For a stage the Organization already completed (in DGII's portal, or before it used the wizard):
 * BillingSoft cannot see that, so the Organization says so, and the wizard moves on.
 */
export function MarkStageDone({ stage, marked }: { stage: CertificationStage; marked: boolean }) {
  const t = useTranslations('tenant.certification.markDone');
  const setCertification = useSetCertification();
  const { submit, pending, error } = useSubmit(async (done: boolean) => {
    setCertification(await api.markCertificationStage(stage, done));
  });

  return (
    <section
      aria-labelledby="mark-stage-done"
      className="flex flex-col gap-2 rounded-xl border border-dashed p-4 text-sm"
    >
      <h3 id="mark-stage-done" className="font-medium">
        {t('title')}
      </h3>
      <p className="text-muted-foreground">{t(marked ? 'markedBody' : 'body')}</p>
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => void submit(!marked)}
        >
          {pending && <Loader2 className="animate-spin" aria-hidden />}
          {marked ? t('undo') : t('action')}
        </Button>
      </div>
      <FormError error={error} />
    </section>
  );
}

/** A short note under a step. */
export function Note({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border bg-muted/40 p-3">{children}</p>;
}
