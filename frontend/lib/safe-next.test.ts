import { describe, expect, it } from 'vitest';
import { safeNextPath, withNext } from './safe-next';

describe('safeNextPath', () => {
  it.each(['/', '/roles', '/organizaciones/42?tab=x#top'])(
    'keeps the same-site path %s',
    (next) => {
      expect(safeNextPath(next)).toBe(next);
    },
  );

  it.each([
    '//evil.example/phish',
    '/\\evil.example',
    '/\t/evil.example',
    '/\n/evil.example',
    'https://evil.example',
    'javascript:alert(1)',
    'roles',
    '',
  ])('refuses %j, falling back to the home page', (next) => {
    expect(safeNextPath(next)).toBe('/');
  });

  it('falls back when there is no next at all', () => {
    expect(safeNextPath(null)).toBe('/');
    expect(safeNextPath(undefined, '/seleccionar-organizacion')).toBe('/seleccionar-organizacion');
  });
});

describe('withNext', () => {
  it('adds the return path, encoded', () => {
    expect(withNext('/login', '/roles?x=1')).toBe('/login?next=%2Froles%3Fx%3D1');
  });

  it('adds nothing for the home page', () => {
    expect(withNext('/login', '/')).toBe('/login');
  });
});
