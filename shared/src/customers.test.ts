import { describe, expect, it } from 'vitest';
import { customerRequestSchema, customerStatusRequestSchema } from './customers';

describe('customerRequestSchema', () => {
  it('trims, and treats blank optional fields as absent', () => {
    expect(
      customerRequestSchema.parse({
        name: ' Hotel Ejemplo ',
        rnc: ' ',
        foreignId: '',
        email: '',
        address: '  ',
      }),
    ).toEqual({ name: 'Hotel Ejemplo' });
  });

  it('accepts a foreign buyer, identified instead of an RNC', () => {
    expect(customerRequestSchema.parse({ name: 'Acme Inc.', foreignId: ' P1234567 ' })).toEqual({
      name: 'Acme Inc.',
      foreignId: 'P1234567',
    });
  });

  it.each([
    ['no name', { name: ' ' }, 'name'],
    ['a name DGII cannot take (over 150)', { name: 'x'.repeat(151) }, 'name'],
    ['a control character', { name: 'Hotel\u0001' }, 'name'],
    ['an invalid RNC', { name: 'X', rnc: '1234' }, 'rnc'],
    ['a foreign ID over 20 characters', { name: 'X', foreignId: 'x'.repeat(21) }, 'foreignId'],
    ['both an RNC and a foreign ID', { name: 'X', rnc: '101000002', foreignId: 'P1' }, 'foreignId'],
    ['an e-mail DGII’s pattern refuses', { name: 'X', email: 'ana@localhost' }, 'email'],
    ['an address over 100 characters', { name: 'X', address: 'x'.repeat(101) }, 'address'],
  ])('refuses %s', (_case, input, path) => {
    const result = customerRequestSchema.safeParse(input);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual([path]);
  });
});

describe('customerStatusRequestSchema', () => {
  it('takes whether the customer is active, and nothing else', () => {
    expect(customerStatusRequestSchema.parse({ isActive: false, name: 'X' })).toEqual({
      isActive: false,
    });
    expect(customerStatusRequestSchema.safeParse({ isActive: 'no' }).success).toBe(false);
  });
});
