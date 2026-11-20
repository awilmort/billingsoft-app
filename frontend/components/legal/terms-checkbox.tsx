'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { TERMS_OF_SERVICE } from '@/content/legal/terms';

/**
 * The terms and conditions, read in place: whoever is about to pay reads what they agree to without
 * leaving the page (and losing what they chose).
 */
export function TermsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations('subscription.terms');
  const locale = useLocale() === 'en' ? 'en' : 'es';
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('updated', { date: TERMS_OF_SERVICE.updated })}
        closeLabel={t('close')}
        className="max-h-[85vh] max-w-2xl overflow-hidden"
      >
        <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-2 text-sm">
          {TERMS_OF_SERVICE[locale].map((section) => (
            <section key={section.heading} className="flex flex-col gap-1.5">
              <h3 className="font-semibold">{section.heading}</h3>
              {section.paragraphs.map((paragraph) => (
                <p key={paragraph} className="text-muted-foreground">
                  {paragraph}
                </p>
              ))}
            </section>
          ))}
        </div>
        <div className="flex justify-end">
          <Button variant="outline" onClick={onClose}>
            {t('close')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The box a person ticks to accept the terms and conditions, with what they include said in the
 * label itself — the recurring charge, the card fee, the price changes — and the full text a click
 * away. Never ticked for them.
 */
export function TermsCheckbox({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** What this acceptance covers, when it is not the usual: sign-up says what follows the trial. */
  label?: string;
}) {
  const t = useTranslations('subscription.terms');
  const id = useId();
  const [reading, setReading] = useState(false);
  return (
    <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 size-5 shrink-0 accent-primary"
      />
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="cursor-pointer">
          {label ?? t('label')}
        </label>
        <button
          type="button"
          onClick={() => setReading(true)}
          className="w-fit text-primary-deep underline underline-offset-4"
        >
          {t('read')}
        </button>
      </div>
      <TermsDialog open={reading} onClose={() => setReading(false)} />
    </div>
  );
}
