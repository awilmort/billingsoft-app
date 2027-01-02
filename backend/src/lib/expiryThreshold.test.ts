import { describe, expect, it } from 'vitest';
import { crossedThreshold } from './expiryThreshold';

const DAY = 24 * 60 * 60 * 1000;
const endsAt = new Date('2027-01-01T04:00:00Z');

describe('crossedThreshold', () => {
  it.each([
    [31, undefined],
    [30, 30],
    [15, 30],
    [14, 14],
    [7, 7],
    [1.5, 7],
    [1, 1],
    [0, 1],
    [-0.01, 0],
    [-90, 0],
  ])('at %s days before the end the threshold is %s', (days, threshold) => {
    const at = new Date(endsAt.getTime() - days * DAY);
    expect(crossedThreshold([30, 14, 7, 1], endsAt, at)).toBe(threshold);
  });
});
