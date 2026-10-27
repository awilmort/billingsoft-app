import { cn } from '@/lib/utils';

/**
 * Text lockup (mark + "BillingSoft") until a designed logo exists; same shape as app/icon.svg.
 * `label` names the surface ("Administración") under the wordmark when given.
 */
export function Wordmark({ label, className }: { label?: string; className?: string }) {
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <span
        aria-hidden
        className="flex size-10 items-center justify-center rounded-lg bg-primary text-lg font-bold text-primary-foreground"
      >
        B
      </span>
      <span className="flex flex-col leading-tight">
        <span className="text-xl font-semibold tracking-tight">BillingSoft</span>
        {label && <span className="text-sm text-muted-foreground">{label}</span>}
      </span>
    </div>
  );
}
