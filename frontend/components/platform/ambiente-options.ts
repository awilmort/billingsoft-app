import { DGII_ENVIRONMENTS } from '@billingsoft/shared';
import type { useTranslations } from 'next-intl';

/** The DGII environments as select options, labeled in the reader's language. */
export function ambienteOptions(t: ReturnType<typeof useTranslations<'platform.ambientes'>>) {
  return DGII_ENVIRONMENTS.map((value) => ({ value, label: t(value) }));
}
