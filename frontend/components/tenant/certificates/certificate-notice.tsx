'use client';

import { TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCertificates } from '@/components/tenant/certificates/use-certificates';
import { usePermission } from '@/components/tenant/tenant-session';
import { CERTIFICATE_PATH } from '@/lib/tenant-routes';
import { useMoment } from '@/lib/use-moment';

/**
 * Tells whoever manages the certificate, on every dashboard page but the certificate's own, that
 * the Organization cannot sign: it has no certificate, or it is expired or not yet valid — or soon
 * will not, within 30 days. Silent while loading and if the check fails: the page itself says more.
 */
export function CertificateNotice() {
  const canManage = usePermission('billing.certificates.manage');
  const onCertificatePage = usePathname() === CERTIFICATE_PATH;
  const certificates = useCertificates({ enabled: canManage });
  const t = useTranslations('tenant.certificateNotice');
  const moment = useMoment();

  if (!canManage || onCertificatePage || !certificates.data) return null;
  const { active } = certificates.data;
  if (active?.state === 'valid') return null;

  const message = !active
    ? t('missing')
    : t(active.state, {
        date: moment(active.state === 'not_yet_valid' ? active.validFrom : active.validTo),
      });
  return (
    <div
      role={active?.state === 'expiring' ? 'status' : 'alert'}
      className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"
    >
      <TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden />
      <p className="flex-1">{message}</p>
      <Link
        href={CERTIFICATE_PATH}
        className="font-medium text-primary-deep underline-offset-4 hover:underline"
      >
        {t('action')}
      </Link>
    </div>
  );
}
