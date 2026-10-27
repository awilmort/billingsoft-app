import { OrganizationDetail } from '@/components/platform/organization-detail';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('organization');

export default async function OrganizationPage({
  params,
}: PageProps<'/platform/organizaciones/[id]'>) {
  const { id } = await params;
  return <OrganizationDetail id={id} />;
}
