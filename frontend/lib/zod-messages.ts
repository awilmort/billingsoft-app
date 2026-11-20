import { z } from 'zod';

/**
 * Zod's own messages, for the checks the `shared` schemas leave without one, in Spanish — and an
 * empty required field says what a person expects ("Este campo es obligatorio."), not "Demasiado
 * pequeño: se esperaba que texto tuviera >=1 caracteres". A message a schema sets itself always wins.
 * Imported for its effect by the hooks that validate forms (use-api-form, use-schema-submit).
 */
z.config({
  ...z.locales.es(),
  customError: (issue) => {
    const required =
      (issue.code === 'too_small' && issue.origin === 'string' && Number(issue.minimum) <= 1) ||
      (issue.code === 'invalid_type' && (issue.input === undefined || issue.input === null));
    return required ? 'Este campo es obligatorio.' : undefined;
  },
});
