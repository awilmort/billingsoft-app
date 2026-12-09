'use client';

import type { LucideIcon } from 'lucide-react';
import { Menu, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type ReactElement, type ReactNode } from 'react';
import { Logo, LogoSymbol } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { setSidebarCollapsed, useSidebarCollapsed } from './sidebar-preference';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

/** Whether `href` is the section the browser is in: `/` only exactly, others with their subpages. */
export function isActiveHref(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

/** In the collapsed sidebar, where only icons show, names `children` beside it on hover and focus. */
function IconHint({
  label,
  enabled,
  children,
}: {
  label: string;
  enabled: boolean;
  children: ReactElement;
}) {
  if (!enabled) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The navigation list. It takes the room its column leaves and scrolls within it, so every item
 * stays reachable however many there are and however short the screen.
 */
function ShellNav({
  items,
  collapsed = false,
  onNavigate,
}: {
  items: NavItem[];
  /** Icons only, each named in a tooltip; the labels stay for screen readers. */
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const t = useTranslations('shell');
  // The browser's path (the shell renders only on the client, after its data loads, so this never
  // meets the rewritten server path).
  const pathname = usePathname();
  return (
    // The inset padding keeps the links' focus rings inside the scrolling box, which clips them.
    <nav
      aria-label={t('navigation')}
      className="-mx-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 py-1 [scrollbar-width:thin]"
    >
      <ul className="flex flex-col gap-1">
        {items.map(({ href, label, icon: Icon }) => {
          const active = isActiveHref(pathname, href);
          return (
            <li key={href}>
              <IconHint label={label} enabled={collapsed}>
                <Link
                  href={href}
                  onClick={onNavigate}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    collapsed && 'justify-center px-0',
                    active ? 'bg-primary text-primary-foreground' : 'hover:bg-accent',
                  )}
                >
                  <Icon className="size-5 shrink-0" aria-hidden />
                  <span className={collapsed ? 'sr-only' : 'truncate'}>{label}</span>
                </Link>
              </IconHint>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The desktop sidebar's foot: collapses it to icons, or expands it back. */
function SidebarToggle({ collapsed }: { collapsed: boolean }) {
  const t = useTranslations('shell');
  const label = collapsed ? t('expandSidebar') : t('collapseSidebar');
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <div className="shrink-0 border-t pt-3">
      <IconHint label={label} enabled={collapsed}>
        <Button
          variant="ghost"
          onClick={() => setSidebarCollapsed(!collapsed)}
          className={cn(
            'h-11 w-full justify-start gap-3 text-muted-foreground',
            collapsed && 'justify-center',
          )}
        >
          <Icon className="size-5" aria-hidden />
          <span className={collapsed ? 'sr-only' : undefined}>{label}</span>
        </Button>
      </IconHint>
    </div>
  );
}

/**
 * The signed-in surfaces' frame (BILLINGSOFT_ARCHITECTURE.md §5.5): a fixed sidebar on desktop that
 * the user can collapse to icons (remembered per browser), a slide-in drawer on phones, and a top
 * bar — `topBarStart` (the org-switcher) on the left, `topBarEnd` (language, account) on the right.
 */
export function AppShell({
  surfaceLabel,
  nav,
  topBarStart,
  topBarEnd,
  children,
}: {
  surfaceLabel: string;
  nav: NavItem[];
  topBarStart?: ReactNode;
  topBarEnd: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations('shell');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const collapsed = useSidebarCollapsed();

  return (
    <TooltipProvider>
      <div
        className={cn(
          'min-h-dvh transition-[padding] duration-200 motion-reduce:transition-none',
          collapsed ? 'lg:pl-16' : 'lg:pl-64',
        )}
      >
        <aside
          data-collapsed={collapsed}
          className={cn(
            'fixed inset-y-0 left-0 z-40 hidden flex-col gap-6 overflow-hidden border-r bg-card py-4 whitespace-nowrap transition-[width] duration-200 motion-reduce:transition-none lg:flex',
            collapsed ? 'w-16 px-2' : 'w-64 px-4',
          )}
        >
          {/* As tall either way, so collapsing does not shift the list. */}
          <div className="flex h-14 shrink-0">
            {collapsed ? <LogoSymbol className="mx-auto" /> : <Logo label={surfaceLabel} />}
          </div>
          <ShellNav items={nav} collapsed={collapsed} />
          <SidebarToggle collapsed={collapsed} />
        </aside>

        <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b bg-card px-2 sm:px-4">
          <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-11 lg:hidden"
                aria-label={t('openMenu')}
              >
                <Menu className="size-5" aria-hidden />
              </Button>
            </SheetTrigger>
            <SheetContent title={t('navigation')} closeLabel={t('closeMenu')}>
              <Logo label={surfaceLabel} className="shrink-0 pt-1" />
              <ShellNav items={nav} onNavigate={() => setDrawerOpen(false)} />
            </SheetContent>
          </Sheet>
          <div className="min-w-0 flex-1">{topBarStart}</div>
          <div className="flex shrink-0 items-center gap-1">{topBarEnd}</div>
        </header>

        <main className="mx-auto w-full max-w-6xl p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    </TooltipProvider>
  );
}
