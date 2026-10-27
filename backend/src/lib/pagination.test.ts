import { describe, expect, it } from 'vitest';
import { pageSchema, pageWindow } from './pagination';

describe('pageSchema', () => {
  it.each([
    ['3', 3],
    [undefined, 1],
    ['0', 1],
    ['-2', 1],
    ['1.5', 1],
    ['dos', 1],
    [['2', '3'], 1],
  ])('reads %j as page %i', (query, page) => {
    expect(pageSchema.parse(query)).toBe(page);
  });
});

describe('pageWindow', () => {
  it('skips the pages before', () => {
    expect(pageWindow(1, 25)).toEqual({ skip: 0, limit: 25 });
    expect(pageWindow(3, 25)).toEqual({ skip: 50, limit: 25 });
  });
});
