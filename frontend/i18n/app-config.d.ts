import type { Locale } from '@billingsoft/shared';
import type messages from '../messages/es.json';

// Spanish is the source of truth for message keys: every `t('…')` is checked against it at compile
// time, and messages.test.ts keeps the English catalog's keys identical.
declare module 'next-intl' {
  interface AppConfig {
    Locale: Locale;
    Messages: typeof messages;
  }
}
