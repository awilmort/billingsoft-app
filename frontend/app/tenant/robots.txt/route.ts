import { disallowEverything } from '@/lib/robots';

export const dynamic = 'force-static';

export function GET() {
  return disallowEverything();
}
