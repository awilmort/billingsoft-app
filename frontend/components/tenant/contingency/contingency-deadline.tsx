'use client';

import type { Contingency } from '@billingsoft/shared';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { useMoment } from '@/lib/use-moment';

/** The clock a contingency is running against: what is due, by when, and whether it is late. */
export function ContingencyDeadline({ contingency }: { contingency: Contingency }) {
  const t = useTranslations('contingency');
  const moment = useMoment();
  const { deadline } = contingency;
  if (!deadline) return null;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span>{t(`deadlines.${deadline.kind}`, { date: moment(deadline.at, { time: true }) })}</span>
      {deadline.overdue && <Badge variant="destructive">{t('overdue')}</Badge>}
    </span>
  );
}
