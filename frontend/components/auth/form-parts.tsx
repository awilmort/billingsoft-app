'use client';

import { useTranslations } from 'next-intl';
import { useId, type ComponentProps } from 'react';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/lib/api';

/** A labeled input with its field error and hint, wired up for screen readers. */
export function FormField({
  label,
  error,
  hint,
  ...inputProps
}: { label: string; error?: string; hint?: string } & ComponentProps<typeof Input>) {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [error && errorId, hint && hintId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        className="h-11"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...inputProps}
      />
      {hint && (
        <p id={hintId} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** A labeled multi-line text field with its field error and hint, wired up for screen readers. */
export function TextAreaField({
  label,
  error,
  hint,
  ...textareaProps
}: { label: string; error?: string; hint?: string } & ComponentProps<'textarea'>) {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [error && errorId, hint && hintId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <textarea
        id={id}
        rows={5}
        className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive md:text-sm"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...textareaProps}
      />
      {hint && (
        <p id={hintId} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** A labeled native select with its field error: native, so it works the same on every phone. */
export function SelectField({
  label,
  error,
  options,
  ...selectProps
}: {
  label: string;
  error?: string;
  options: readonly { value: string; label: string }[];
} & ComponentProps<'select'>) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        className="h-11 w-full rounded-md border border-input bg-transparent px-3 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive md:text-sm"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        {...selectProps}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {error && (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** The error a form failed with, announced to screen readers. Renders nothing without one. */
export function FormError({ error }: { error: unknown }) {
  const t = useTranslations('common');
  return (
    <div aria-live="polite">
      {error !== null && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {errorMessage(error, t('unexpectedError'))}
        </p>
      )}
    </div>
  );
}

/** A form's success message, announced to screen readers. */
export function FormStatus({ children }: { children: string }) {
  return (
    <p role="status" className="text-sm">
      {children}
    </p>
  );
}
