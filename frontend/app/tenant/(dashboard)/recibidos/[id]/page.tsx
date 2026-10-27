import { RequirePermission } from '@/components/tenant/can';
import { ReceivedDetail } from '@/components/tenant/received/received';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('receivedDocument');

export default async function ReceivedDocumentPage({
  params,
}: PageProps<'/tenant/recibidos/[id]'>) {
  const { id } = await params;
  return (
    <RequirePermission permission="billing.received.view">
      <ReceivedDetail id={id} />
    </RequirePermission>
  );
}
