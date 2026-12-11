import { OrganizationCertification } from '@/components/platform/organization-certification';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('organizationCertification');

export default async function OrganizationCertificationPage({
  params,
}: PageProps<'/platform/organizaciones/[id]/certificacion'>) {
  const { id } = await params;
  return <OrganizationCertification id={id} />;
}
