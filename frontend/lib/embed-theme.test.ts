import { describe, expect, it } from 'vitest';
import { accentStyle, readableOn } from './embed-theme';

describe('readableOn', () => {
  it('puts white text on dark colors and dark text on light ones', () => {
    expect(readableOn('#1a73e8')).toBe('#ffffff');
    expect(readableOn('#000000')).toBe('#ffffff');
    expect(readableOn('#ffeb3b')).toBe('#0f2a1e');
    expect(readableOn('#ffffff')).toBe('#0f2a1e');
  });
});

describe('accentStyle', () => {
  it('keeps the dashboard’s look when no color was asked for', () => {
    expect(accentStyle(undefined)).toBeUndefined();
  });

  it('replaces the accent, its text, its deeper shade and the focus ring', () => {
    expect(accentStyle('#1a73e8')).toEqual({
      '--primary': '#1a73e8',
      '--primary-foreground': '#ffffff',
      '--primary-deep': '#1456ae',
      '--ring': '#1a73e8',
    });
  });
});
