import { describe, expect, it } from 'vitest';
import { contactRequestSchema } from './contact';

const valid = {
  name: 'Ana Pérez',
  email: 'ana@example.com',
  message: 'Quisiera una demostración para mi empresa.',
  locale: 'es',
};

describe('contactRequestSchema', () => {
  it('treats blank optional fields as not given', () => {
    expect(contactRequestSchema.parse({ ...valid, company: '  ', phone: '' })).toEqual(valid);
  });

  it('keeps optional fields that are given, trimmed', () => {
    expect(contactRequestSchema.parse({ ...valid, company: ' Hotel SRL ' }).company).toBe(
      'Hotel SRL',
    );
  });

  it('requires a message of some substance', () => {
    expect(contactRequestSchema.safeParse({ ...valid, message: 'hola' }).success).toBe(false);
  });

  it('accepts only the offered languages', () => {
    expect(contactRequestSchema.safeParse({ ...valid, locale: 'fr' }).success).toBe(false);
  });
});
