const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Of `thresholds` (days before `endsAt`, largest first), the smallest already crossed at `at`: which
 * warning is due. 0 once `endsAt` has passed; none while it is further off than all of them.
 */
export function crossedThreshold(
  thresholds: readonly number[],
  endsAt: Date,
  at: Date,
): number | undefined {
  const daysLeft = (endsAt.getTime() - at.getTime()) / DAY_MS;
  return daysLeft < 0 ? 0 : thresholds.findLast((days) => daysLeft <= days);
}
