'use client';

import type { LucideIcon } from 'lucide-react';
import { Menu } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Wordmark } from '@/components/brand/wordmark';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

/** Whether `href` is the section the browser is in: `/` only exactly, others with their subpages. */
export function isActiveHref(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

function ShellNav({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  const t = useTranslations('shell');
  // The browser's path (the shell renders only on the client, after its data loads, so this never
  // meets the rewritten server path).
  const pathname = usePathname();
  return (
    <nav aria-label={t('navigation')}>
      <ul className="flex flex-col gap-1">
        {items.map(({ href, label, icon: Icon }) => {
          const active = isActiveHref(pathname, href);
          return (
            <li key={href}>
              <Link
                href={href}
                onClick={onNavigate}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  active ? 'bg-primary text-primary-foreground' : 'hover:bg-accent',
                )}
              >
                <Icon className="size-5" aria-hidden />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The signed-in surfaces' frame (BILLINGSOFT_ARCHITECTURE.md §5.5): a fixed sidebar on desktop, a
 * slide-in drawer on phones, and a top bar — `topBarStart` (the org-switcher) on the left,
 * `topBarEnd` (language, account) on the right.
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

  return (
    <div className="min-h-dvh lg:pl-64">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col gap-8 border-r bg-card p-4 lg:flex">
        <Wordmark label={surfaceLabel} />
        <ShellNav items={nav} />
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
            <Wordmark label={surfaceLabel} className="pt-1" />
            <ShellNav items={nav} onNavigate={() => setDrawerOpen(false)} />
          </SheetContent>
        </Sheet>
        <div className="min-w-0 flex-1">{topBarStart}</div>
        <div className="flex shrink-0 items-center gap-1">{topBarEnd}</div>
      </header>

      <main className="mx-auto w-full max-w-6xl p-4 sm:p-6 lg:p-8">{children}</main>
    </div>
  );
}
