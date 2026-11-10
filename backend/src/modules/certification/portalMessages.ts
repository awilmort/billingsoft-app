import type { AutomationHint } from '@billingsoft/shared';

/**
 * What a message of DGII's certification portal means for the automation (its step log, or what a
 * form answered): nothing to act on, an error BillingSoft fixes itself by doing the step again, or
 * one only the Organization can fix, with what to tell it.
 */
export type PortalMessageMeaning =
  { kind: 'info' } | { kind: 'fixable' } | { kind: 'needs_organization'; hint: AutomationHint };

/**
 * The errors BillingSoft knows, first match wins. A file DGII found malformed is BillingSoft's to
 * fix (it generates it again); the Organization's records and certificate are the Organization's.
 */
const KNOWN_ERRORS: { pattern: RegExp; meaning: PortalMessageMeaning }[] = [
  { pattern: /estructura (del )?xml|falta la etiqueta/i, meaning: { kind: 'fixable' } },
  {
    pattern: /representante/i,
    meaning: { kind: 'needs_organization', hint: 'representative' },
  },
  {
    pattern: /certificado|firma/i,
    meaning: { kind: 'needs_organization', hint: 'certificate' },
  },
  {
    pattern: /obligaciones|estatus del rnc|rnc .*(inactivo|suspendido|no activo)/i,
    meaning: { kind: 'needs_organization', hint: 'rnc_status' },
  },
];

/**
 * DGII asks for something instead of reporting an error: the representative has no Oficina Virtual
 * yet, and DGII notifies the role there. Its words carry none of the error words below.
 */
const OFV_NOT_ACTIVATED = /debe activar su Oficina Virtual/i;

/** Words DGII's error messages use; a message without them is information, not an error. */
const ERROR_WORDS =
  /error|rechaz|inv[aá]lid|no (es |son )?v[aá]lid|no cumple|no corresponde|no fue posible|falta/i;

export function meaningOf(message: string): PortalMessageMeaning {
  if (OFV_NOT_ACTIVATED.test(message)) {
    return { kind: 'needs_organization', hint: 'representative_ofv' };
  }
  const known = KNOWN_ERRORS.find(({ pattern }) => pattern.test(message));
  if (known && ERROR_WORDS.test(message)) return known.meaning;
  if (ERROR_WORDS.test(message)) return { kind: 'needs_organization', hint: 'unknown' };
  return { kind: 'info' };
}
