import { MonitoringBoard } from '@/components/platform/monitoring-board';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('monitoring');

export default function MonitoringPage() {
  return <MonitoringBoard />;
}
