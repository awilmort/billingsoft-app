import type { CSSProperties } from 'react';

/** The channel of an sRGB color (0–255) as the WCAG relative luminance formula wants it. */
function linear(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function channelsOf(color: string): [number, number, number] {
  return [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16)) as [
    number,
    number,
    number,
  ];
}

const WHITE = '#ffffff';
/** The dashboard's own dark text, which is also near-black enough to read on a light accent. */
const DARK = '#0f2a1e';
const DARK_LUMINANCE = 0.02;

/** `#rrggbb` as the text color that reads better on it: white or dark. */
export function readableOn(color: string): string {
  const [r, g, b] = channelsOf(color).map(linear) as [number, number, number];
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const againstWhite = 1.05 / (luminance + 0.05);
  const againstDark = (luminance + 0.05) / (DARK_LUMINANCE + 0.05);
  return againstWhite >= againstDark ? WHITE : DARK;
}

/** `color` darkened by a quarter: for links and small text on a light page. */
function deepen(color: string): string {
  const channels = channelsOf(color).map((channel) =>
    Math.round(channel * 0.75)
      .toString(16)
      .padStart(2, '0'),
  );
  return `#${channels.join('')}`;
}

/**
 * The look a session asks for (`accentColor`, `#rrggbb`): the dashboard's accent, replaced. Its
 * contrast on the partner's page is the partner's to choose; the text on it is white or dark,
 * whichever reads better.
 */
export function accentStyle(accentColor: string | undefined): CSSProperties | undefined {
  if (!accentColor) return undefined;
  return {
    '--primary': accentColor,
    '--primary-foreground': readableOn(accentColor),
    '--primary-deep': deepen(accentColor),
    '--ring': accentColor,
  } as CSSProperties;
}
