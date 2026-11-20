import { TERMS_VERSION } from '@billingsoft/shared';
import { describe, expect, it } from 'vitest';
import { TERMS_OF_SERVICE } from '@/content/legal/terms';

describe('the terms and conditions', () => {
  it('are dated with the version Organizations accept, so changing one changes the other', () => {
    expect(TERMS_OF_SERVICE.updated).toBe(TERMS_VERSION);
  });

  it('say, in both languages, what the checkout says is accepted', () => {
    for (const locale of ['es', 'en'] as const) {
      const text = TERMS_OF_SERVICE[locale]
        .map((section) => `${section.heading} ${section.paragraphs.join(' ')}`)
        .join(' ')
        .toLowerCase();
      // Recurring charge, the card fee, extra transactions, price changes, and non-payment.
      const concepts =
        locale === 'es'
          ? [
              'renueva automáticamente',
              'cargo por procesamiento',
              'transacciones adicionales',
              'cambios de precio',
              '3 días',
              '30 días',
            ]
          : [
              'renews automatically',
              'processing fee',
              'extra transactions',
              'price changes',
              '3 days',
              '30 days',
            ];
      for (const concept of concepts) expect(text, concept).toContain(concept);
    }
  });
});
