import { describe, expect, it } from 'vitest';
import { recordSequenceRequestSchema } from './sequences';

describe('recordSequenceRequestSchema', () => {
  it('reads numbers from a form, and a blank expiry as none', () => {
    expect(
      recordSequenceRequestSchema.parse({
        documentType: '32',
        rangeStart: '1',
        rangeEnd: '500',
        expiresOn: '',
      }),
    ).toEqual({ documentType: '32', rangeStart: 1, rangeEnd: 500 });
  });

  it.each([
    ['an end before the start', { rangeStart: 10, rangeEnd: 9 }, 'rangeEnd'],
    ['more than 10 digits', { rangeEnd: 10_000_000_000 }, 'rangeEnd'],
    ['a fraction', { rangeStart: 1.5 }, 'rangeStart'],
    ['an invalid date', { expiresOn: '2027-02-30' }, 'expiresOn'],
    ['an unknown type', { documentType: '35' }, 'documentType'],
  ])('refuses %s', (_case, change, path) => {
    const result = recordSequenceRequestSchema.safeParse({
      documentType: '31',
      rangeStart: 1,
      rangeEnd: 100,
      expiresOn: '2027-12-31',
      ...change,
    });
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual([path]);
  });
});
