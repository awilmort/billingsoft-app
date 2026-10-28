import { Check, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** The marketing pages' content width and side gutters. */
export const CONTAINER = 'mx-auto w-full max-w-6xl px-4 sm:px-6';

/**
 * A section's background: the page's Mist (`plain`), white (`card`) to set it apart from its
 * neighbors, or Deep leaf (`inverse`) for the few bands that should stand out.
 */
export type SectionTone = 'plain' | 'card' | 'inverse';

const TONES: Record<SectionTone, string> = {
  plain: 'bg-background',
  card: 'border-y bg-card',
  inverse: 'bg-inverse text-inverse-foreground',
};

/** The short label above a heading. */
export function Eyebrow({ inverse, children }: { inverse?: boolean; children: ReactNode }) {
  return (
    <p
      className={cn(
        'text-sm font-semibold tracking-wider uppercase',
        inverse ? 'text-highlight' : 'text-primary-deep',
      )}
    >
      {children}
    </p>
  );
}

/** A marketing page's section: an optional eyebrow, its heading and lead, then its content. */
export function Section({
  id,
  tone = 'plain',
  eyebrow,
  title,
  lead,
  children,
}: {
  id?: string;
  tone?: SectionTone;
  eyebrow?: string;
  title: string;
  lead?: string;
  children: ReactNode;
}) {
  const inverse = tone === 'inverse';
  return (
    <section id={id} className={cn('scroll-mt-20', TONES[tone])}>
      <div className={cn(CONTAINER, 'flex flex-col gap-10 py-16 sm:py-24')}>
        <div className="flex max-w-3xl flex-col gap-3">
          {eyebrow && <Eyebrow inverse={inverse}>{eyebrow}</Eyebrow>}
          <h2 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            {title}
          </h2>
          {lead && (
            <p
              className={cn(
                'text-lg text-pretty',
                inverse ? 'text-inverse-muted-foreground' : 'text-muted-foreground',
              )}
            >
              {lead}
            </p>
          )}
        </div>
        {children}
      </div>
    </section>
  );
}

/** An icon in the logo's leaf shape. */
export function IconTile({ icon: Icon, inverse }: { icon: LucideIcon; inverse?: boolean }) {
  return (
    <span
      className={cn(
        'flex size-11 shrink-0 items-center justify-center leaf-tile',
        inverse ? 'bg-primary text-highlight' : 'bg-secondary text-primary',
      )}
    >
      <Icon className="size-5" aria-hidden />
    </span>
  );
}

/** A list of short statements, each with a check mark. */
export function CheckList({
  items,
  inverse,
  className,
}: {
  items: string[];
  inverse?: boolean;
  className?: string;
}) {
  return (
    <ul className={cn('flex flex-col gap-3', className)}>
      {items.map((item) => (
        <li key={item} className="flex gap-3">
          <Check
            className={cn('mt-0.5 size-5 shrink-0', inverse ? 'text-highlight' : 'text-primary')}
            aria-hidden
          />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}
