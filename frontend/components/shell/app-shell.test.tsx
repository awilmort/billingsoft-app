/** @vitest-environment jsdom */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { FileText, House, ShieldCheck } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { AppShell, isActiveHref, type NavItem } from './app-shell';
import { SIDEBAR_COLLAPSED_KEY, setSidebarCollapsed } from './sidebar-preference';

vi.mock('next/navigation', () => ({ usePathname: () => '/documentos' }));

const NAV: NavItem[] = [
  { href: '/', label: 'Inicio', icon: House },
  { href: '/documentos', label: 'Documentos', icon: FileText },
  { href: '/seguridad', label: 'Seguridad', icon: ShieldCheck },
];

const renderShell = () =>
  renderWithProviders(
    <AppShell surfaceLabel="Aplicación" nav={NAV} topBarEnd={null}>
      <p>Contenido</p>
    </AppShell>,
  );

/** The desktop sidebar (the drawer, when open, is a dialog of its own). */
const sidebar = () => screen.getByRole('complementary');

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AppShell sidebar', () => {
  it('lets the navigation scroll inside the sidebar, so no item falls off a short screen', () => {
    renderShell();

    const nav = within(sidebar()).getByRole('navigation', { name: 'Navegación principal' });
    expect(nav.className).toContain('overflow-y-auto');
    // Without `min-h-0` a flex child grows to its content and never scrolls.
    expect(nav.className).toContain('min-h-0');
    expect(within(nav).getAllByRole('link')).toHaveLength(3);
  });

  it('collapses to icons and back, keeping every link named and the current one marked', () => {
    renderShell();

    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Contraer menú' }));

    expect(sidebar().getAttribute('data-collapsed')).toBe('true');
    const current = within(sidebar()).getByRole('link', { name: 'Documentos' });
    expect(current.getAttribute('aria-current')).toBe('page');
    expect(within(sidebar()).getByRole('link', { name: 'Seguridad' })).toBeDefined();

    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Expandir menú' }));

    expect(sidebar().getAttribute('data-collapsed')).toBe('false');
    expect(within(sidebar()).getByRole('button', { name: 'Contraer menú' })).toBeDefined();
  });

  it('names each icon in a tooltip while collapsed', async () => {
    renderShell();
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Contraer menú' }));

    fireEvent.focus(within(sidebar()).getByRole('link', { name: 'Seguridad' }));

    expect((await screen.findByRole('tooltip')).textContent).toBe('Seguridad');
  });

  it('remembers the choice in this browser', () => {
    const first = renderShell();
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Contraer menú' }));
    expect(window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('true');
    first.unmount();

    renderShell();

    expect(sidebar().getAttribute('data-collapsed')).toBe('true');
  });

  it('follows a change made in another tab', () => {
    renderShell();

    act(() => {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, 'true');
      window.dispatchEvent(new StorageEvent('storage', { key: SIDEBAR_COLLAPSED_KEY }));
    });

    expect(sidebar().getAttribute('data-collapsed')).toBe('true');
  });

  it('still collapses when the browser refuses storage, only for this page', () => {
    setSidebarCollapsed(false);
    const refused = () => {
      throw new DOMException('Storage is disabled', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refused);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refused);
    renderShell();

    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Contraer menú' }));

    expect(sidebar().getAttribute('data-collapsed')).toBe('true');
  });
});

describe('AppShell drawer (phones)', () => {
  it('opens a scrollable navigation that closes once a link is chosen', async () => {
    // jsdom cannot follow the link; only the drawer's reaction to the click matters here.
    const stayOnPage = (event: MouseEvent) => event.preventDefault();
    document.addEventListener('click', stayOnPage);
    renderShell();

    fireEvent.click(screen.getByRole('button', { name: 'Abrir menú' }));
    const drawer = await screen.findByRole('dialog', { name: 'Navegación principal' });
    const nav = within(drawer).getByRole('navigation');
    expect(nav.className).toContain('overflow-y-auto');

    fireEvent.click(within(nav).getByRole('link', { name: 'Seguridad' }));

    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    document.removeEventListener('click', stayOnPage);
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
