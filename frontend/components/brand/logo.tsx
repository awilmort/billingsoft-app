import Image from 'next/image';
import { cn } from '@/lib/utils';

/** The horizontal logo's proportions (its SVG viewBox), so it never stretches. */
const LOGO_WIDTH = 363.76;
const LOGO_HEIGHT = 84;

/** At 32px tall the logo is 139px wide, above the brand kit's 100px minimum. */
const RENDER_HEIGHT = 32;

/**
 * The BillingSoft logo (brand/BRAND.md): `color` on light backgrounds, `reversed` on Forest green
 * or dark ones. `label` names the surface ("Administración") under the logo when given.
 */
export function Logo({
  tone = 'color',
  label,
  className,
}: {
  tone?: 'color' | 'reversed';
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-start gap-1', className)}>
      <Image
        src={`/brand/billingsoft-logo-horizontal-${tone}.svg`}
        alt="BillingSoft"
        width={Math.round((LOGO_WIDTH * RENDER_HEIGHT) / LOGO_HEIGHT)}
        height={RENDER_HEIGHT}
      />
      {/* Aligned with the logotype, which starts 41px in at this height. */}
      {label && <span className="pl-[41px] text-sm text-muted-foreground">{label}</span>}
    </div>
  );
}

/** The logo's symbol alone, as tall as `<Logo />`: for spaces too narrow for the horizontal logo. */
export function LogoSymbol({ className }: { className?: string }) {
  return (
    <Image
      src="/brand/billingsoft-symbol-color.svg"
      alt="BillingSoft"
      width={RENDER_HEIGHT}
      height={RENDER_HEIGHT}
      className={className}
    />
  );
}
