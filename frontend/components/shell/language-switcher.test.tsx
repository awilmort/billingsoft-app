/** @vitest-environment jsdom */
import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { isActiveHref } from './app-shell';
import { LanguageSwitcher } from './language-switcher';

const router = { refresh: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));

beforeEach(() => {
  router.refresh.mockReset();
  document.cookie = 'NEXT_LOCALE=; Max-Age=0; Path=/';
});

const choose = async (language: string) => {
  fireEvent.keyDown(screen.getByRole('button', { name: /Idioma|Language/ }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitemradio', { name: language }));
};

describe('LanguageSwitcher', () => {
  it('remembers the choice in a cookie the server reads, and re-renders in place', async () => {
    renderWithProviders(<LanguageSwitcher />);

    await choose('English');

    expect(document.cookie).toContain('NEXT_LOCALE=en');
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the current language is chosen again', async () => {
    renderWithProviders(<LanguageSwitcher />);

    await choose('Español');

    expect(document.cookie).not.toContain('NEXT_LOCALE');
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('offers each language in its own name, from either language', async () => {
    renderWithProviders(<LanguageSwitcher />, { locale: 'en' });

    fireEvent.keyDown(screen.getByRole('button', { name: 'Language' }), { key: 'Enter' });

    expect(
      (await screen.findByRole('menuitemradio', { name: 'Español' })).getAttribute('lang'),
    ).toBe('es');
    expect(
      screen.getByRole('menuitemradio', { name: 'English' }).getAttribute('aria-checked'),
    ).toBe('true');
  });
});

describe('isActiveHref', () => {
  it('matches the home page exactly, and other sections with their subpages', () => {
    expect(isActiveHref('/', '/')).toBe(true);
    expect(isActiveHref('/roles', '/')).toBe(false);
    expect(isActiveHref('/organizaciones/42', '/organizaciones')).toBe(true);
    expect(isActiveHref('/organizaciones-x', '/organizaciones')).toBe(false);
  });
});
