import type { ReactNode } from 'react';
import { Wordmark } from '@/components/brand/wordmark';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';

/** The signed-out pages of a surface (login, password and email links): a centered card. */
export function AuthCard({
  surfaceLabel,
  title,
  description,
  children,
}: {
  /** The surface's name under the wordmark ("Aplicación", "Administración"). */
  surfaceLabel: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-8 p-4">
      <Wordmark label={surfaceLabel} />
      <Card className="w-full max-w-sm">
        <CardHeader>
          <h1 className="text-lg leading-none font-semibold">{title}</h1>
          {description && <CardDescription>{description}</CardDescription>}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </main>
  );
}
