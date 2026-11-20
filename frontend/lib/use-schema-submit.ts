'use client';

import { useState } from 'react';
import type { z } from 'zod';
import { ApiError } from '@/lib/api';
import '@/lib/zod-messages';

/** A schema's issues as the form's `fieldErrors`: the first message per dotted path (`admin.email`). */
export function fieldErrorsOf(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const path = issue.path.join('.');
    fields[path] ??= issue.message;
  }
  return fields;
}

/**
 * `useSubmit` for a form that keeps its fields in state: checks the values against the same `shared`
 * schema the API validates with (BILLINGSOFT_ARCHITECTURE.md §5.5) *before* anything is sent. A form
 * with a mistake names it on its field and makes no request at all; what the API still refuses is
 * named on the same fields. `submit` takes the form's values as typed and hands `action` the schema's
 * parsed output. Repeat submissions while one is in flight are ignored.
 *
 * Forms built on react-hook-form use `useApiForm` instead; this is the same promise for the rest.
 */
export function useSchemaSubmit<Input, Output>(
  schema: z.ZodType<Output, Input>,
  action: (values: Output) => Promise<void>,
) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [invalid, setInvalid] = useState<Record<string, string>>({});

  /** Whether the form was sent and accepted. */
  async function submit(values: Input): Promise<boolean> {
    if (pending) return false;
    setError(null);

    const parsed = schema.safeParse(values);
    if (!parsed.success) {
      setInvalid(fieldErrorsOf(parsed.error));
      return false;
    }
    setInvalid({});

    setPending(true);
    try {
      await action(parsed.data);
      return true;
    } catch (err) {
      setError(err);
      return false;
    } finally {
      setPending(false);
    }
  }

  const fieldErrors = Object.keys(invalid).length
    ? invalid
    : error instanceof ApiError
      ? (error.fields ?? {})
      : {};
  return { submit, pending, error, fieldErrors };
}
