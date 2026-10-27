import { cookies } from 'next/headers';
import { locale as marketingLocale } from 'next/root-params';
import { getRequestConfig } from 'next-intl/server';
import { LOCALE_COOKIE, resolveLocale } from '@/lib/i18n';

/**
 * Which language a server render uses. In order: an explicit one (`getTranslations({ locale })`,
 * e.g. in route handlers), the marketing site's `[locale]` segment — read without touching the
 * request, so marketing pages stay static — and otherwise, on the signed-in surfaces, the
 * visitor's choice from the language switcher's cookie.
 */
export default getRequestConfig(async ({ locale: explicit }) => {
  const requested =
    explicit ?? (await marketingLocale()) ?? (await cookies()).get(LOCALE_COOKIE)?.value;
  const locale = resolveLocale(requested);
  const messages = (await import(`../messages/${locale}.json`)) as {
    default: typeof import('../messages/es.json');
  };
  return { locale, messages: messages.default };
});
