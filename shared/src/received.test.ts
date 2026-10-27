import { describe, expect, it } from 'vitest';
import { decideRequestSchema } from './received';

const fieldErrors = (body: unknown) =>
  decideRequestSchema
    .safeParse(body)
    .error?.issues.map(({ path, message }) => [path.join('.'), message]);

describe('decideRequestSchema', () => {
  it('accepts an approval, without a reason', () => {
    expect(decideRequestSchema.parse({ decision: 'approved', reason: 'ignorado' })).toEqual({
      decision: 'approved',
    });
  });

  it('accepts a rejection with its reason, trimmed', () => {
    expect(decideRequestSchema.parse({ decision: 'rejected', reason: '  Precio errado ' })).toEqual(
      {
        decision: 'rejected',
        reason: 'Precio errado',
      },
    );
  });

  it.each([
    ['a rejection without a reason', { decision: 'rejected' }, 'reason'],
    ['a rejection with a blank reason', { decision: 'rejected', reason: '   ' }, 'reason'],
    ['a reason over 250 characters', { decision: 'rejected', reason: 'x'.repeat(251) }, 'reason'],
    ['another decision', { decision: 'pending' }, 'decision'],
  ])('refuses %s', (_case, body, field) => {
    expect(fieldErrors(body)?.map(([path]) => path)).toContain(field);
  });

  it('asks for the reason in words', () => {
    expect(fieldErrors({ decision: 'rejected', reason: '' })).toEqual([
      ['reason', 'Indique el motivo del rechazo.'],
    ]);
  });
});
