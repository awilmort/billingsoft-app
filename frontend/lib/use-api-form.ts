'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import {
  useForm,
  type FieldError,
  type FieldValues,
  type Path,
  type Resolver,
  type UseFormProps,
} from 'react-hook-form';
import type { z } from 'zod';
import { ApiError } from '@/lib/api';
import '@/lib/zod-messages';

/**
 * A form validated in the browser with the same `shared` schema the API validates with
 * (BILLINGSOFT_ARCHITECTURE.md §5.5), so most mistakes are named before anything is sent, and
 * whatever the API still refuses is named on the same fields. `Values` are the form's own (strings
 * as typed); the action receives the schema's parsed output.
 */
export function useApiForm<Values extends FieldValues, Output>(
  schema: z.ZodType<Output>,
  options: Omit<UseFormProps<Values, unknown, Output>, 'resolver'>,
) {
  const form = useForm<Values, unknown, Output>({
    ...options,
    // The schema's input is the API's (blank fields may be absent); the form's values are strings.
    resolver: zodResolver(schema as z.ZodType<Output, Values>) as Resolver<Values, unknown, Output>,
  });
  const [error, setError] = useState<unknown>(null);

  /** The form's submit handler: validates, then runs `action`, reporting how it failed. */
  const submitWith = (action: (values: Output) => Promise<void>) =>
    form.handleSubmit(async (values) => {
      setError(null);
      try {
        await action(values);
      } catch (err) {
        setError(err);
        if (err instanceof ApiError) {
          for (const [path, message] of Object.entries(err.fields ?? {})) {
            form.setError(path as Path<Values>, { type: 'server', message });
          }
        }
      }
    });

  return { form, error, submitWith, pending: form.formState.isSubmitting };
}

/**
 * The message of an error a list of fields has as a whole (too few lines…): from the schema it is
 * the list's `root`, from the API the list itself.
 */
export function listErrorMessage(error: unknown): string | undefined {
  const list = error as (FieldError & { root?: FieldError }) | undefined;
  return list?.root?.message ?? list?.message;
}
