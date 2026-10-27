import { describe, expect, it } from 'vitest';
import { healthResponseSchema } from './health';

describe('healthResponseSchema', () => {
  it('accepts a healthy response', () => {
    const body = { status: 'ok', mongo: 'up', dgiiEnvironment: 'testecf' };
    expect(healthResponseSchema.parse(body)).toEqual(body);
  });

  it('accepts a degraded response', () => {
    const body = { status: 'degraded', mongo: 'down', dgiiEnvironment: 'ecf' };
    expect(healthResponseSchema.parse(body)).toEqual(body);
  });

  it('rejects an unknown DGII environment', () => {
    const body = { status: 'ok', mongo: 'up', dgiiEnvironment: 'production' };
    expect(healthResponseSchema.safeParse(body).success).toBe(false);
  });
});
