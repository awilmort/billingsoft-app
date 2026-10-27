import { z } from 'zod';

/** An optional field of a form: blank (or only spaces) means absent. */
export const blankToAbsent = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    schema.optional(),
  );
