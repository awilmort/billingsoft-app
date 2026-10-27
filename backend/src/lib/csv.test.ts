import { describe, expect, it } from 'vitest';
import { csvField, csvRow } from './csv';

describe('csvField', () => {
  it.each([
    ['E310000000001', 'E310000000001'],
    ['2950.00', '2950.00'],
    ['', ''],
    ['Hotel Ejemplo, S.A.', '"Hotel Ejemplo, S.A."'],
    ['El "Mejor" Hotel', '"El ""Mejor"" Hotel"'],
    ['Calle 1\nPiso 2', '"Calle 1\nPiso 2"'],
  ])('writes %j as %j', (value, written) => {
    expect(csvField(value)).toBe(written);
  });

  it.each([
    ['=HYPERLINK("http://x")', `"'=HYPERLINK(""http://x"")"`],
    ['+1-2', "'+1-2"],
    ['-2+3', "'-2+3"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['\tTab', "'\tTab"],
  ])('keeps %j from being read as a formula', (value, written) => {
    expect(csvField(value)).toBe(written);
  });
});

describe('csvRow', () => {
  it('joins the fields with commas, absent ones empty, ending in CRLF', () => {
    expect(csvRow(['a', undefined, 'b, c'])).toBe('a,,"b, c"\r\n');
  });
});
