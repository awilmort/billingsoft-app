import { ContingenciesList } from '@/components/platform/contingencies-list';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('contingencies');

export default function ContingenciesPage() {
  return <ContingenciesList />;
}
