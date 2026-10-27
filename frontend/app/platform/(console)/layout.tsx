import type { ReactNode } from 'react';
import { PlatformShell } from '@/components/platform/platform-shell';

/** Every console page: inside the shell, which requires an operator's session. */
export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return <PlatformShell>{children}</PlatformShell>;
}
