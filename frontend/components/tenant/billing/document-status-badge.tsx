'use client';

import type { DocumentStatus } from '@billingsoft/shared';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';

/** How each status reads at a glance: settled, needing attention, or refused. */
const VARIANTS: Record<DocumentStatus, 'neutral' | 'success' | 'warning' | 'destructive'> = {
  signed: 'warning',
  in_process: 'neutral',
  accepted: 'success',
  conditionally_accepted: 'warning',
  rejected: 'destructive',
  unresolved: 'warning',
  annulled: 'neutral',
};

/** Where a document stands with DGII, in words. */
export function DocumentStatusBadge({ status }: { status: DocumentStatus }) {
  const t = useTranslations('ecf.statuses');
  return <Badge variant={VARIANTS[status]}>{t(status)}</Badge>;
}
