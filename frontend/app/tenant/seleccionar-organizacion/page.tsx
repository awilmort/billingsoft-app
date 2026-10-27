import { OrganizationPicker } from '@/components/tenant/organization-picker';
import { titleFrom } from '@/lib/metadata';
import { NEXT_PARAM } from '@/lib/safe-next';
import { singleSearchParam, type SearchParams } from '@/lib/search-params';

export const generateMetadata = titleFrom('selectOrganization');

/** Where the dashboard sends a user with several Organizations and none chosen yet. */
export default async function SelectOrganizationPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const next = await singleSearchParam(searchParams, NEXT_PARAM);
  return <OrganizationPicker next={next || undefined} />;
}
