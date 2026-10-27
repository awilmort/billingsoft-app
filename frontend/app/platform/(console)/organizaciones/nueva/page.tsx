import { CreateOrganizationForm } from '@/components/platform/create-organization-form';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('newOrganization');

export default function NewOrganizationPage() {
  return <CreateOrganizationForm />;
}
