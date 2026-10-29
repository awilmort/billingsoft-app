'use client';

import type { DocumentStatus } from '@billingsoft/shared';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { DOCUMENT_STATUS_VARIANTS } from '@/lib/document-status';

/** Where a document stands with DGII, in words. */
export function DocumentStatusBadge({ status }: { status: DocumentStatus }) {
  const t = useTranslations('ecf.statuses');
  return (
    <Badge variant={DOCUMENT_STATUS_VARIANTS[status]}>
      {status === 'in_process' && <Loader2 className="size-3 animate-spin" aria-hidden />}
      {t(status)}
    </Badge>
  );
}
