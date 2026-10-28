import { ECF_TYPES, type Locale } from '@billingsoft/shared';
import { getTranslations } from 'next-intl/server';

/** Every e-CF type, by the prefix its e-NCF carries (E31…) and its name. */
export async function EcfTypeGrid({ locale }: { locale: Locale }) {
  const t = await getTranslations({ locale, namespace: 'ecf.types' });
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {ECF_TYPES.map((type) => (
        <li key={type} className="flex flex-col gap-1 rounded-xl border bg-card p-4 shadow-xs">
          <span className="text-sm font-semibold text-primary-deep tabular-nums">E{type}</span>
          <span className="text-sm font-medium text-pretty">{t(type)}</span>
        </li>
      ))}
    </ul>
  );
}
