'use client';

import type { HealthResponse } from '@billingsoft/shared';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { fetchHealth } from '@/lib/api';

type State =
  { kind: 'loading' } | { kind: 'loaded'; health: HealthResponse } | { kind: 'unreachable' };

/**
 * The API's health as seen from this surface's host: proves the whole chain (this host → Vercel's
 * `/api` rewrite → Render → MongoDB) works, and shows which DGII environment the API targets.
 */
export function ApiStatus() {
  const t = useTranslations('status');
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    let active = true;
    fetchHealth()
      .then((health) => active && setState({ kind: 'loaded', health }))
      .catch(() => active && setState({ kind: 'unreachable' }));
    return () => {
      active = false;
    };
  }, []);

  if (state.kind === 'loading') {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {t('checking')}
      </p>
    );
  }

  if (state.kind === 'unreachable') {
    return (
      <ul className="flex flex-col gap-2 text-sm">
        <StatusRow ok={false} label={t('api')} value={t('offline')} />
      </ul>
    );
  }

  const { health } = state;
  return (
    <ul className="flex flex-col gap-2 text-sm">
      <StatusRow ok label={t('api')} value={t('online')} />
      <StatusRow
        ok={health.mongo === 'up'}
        label={t('database')}
        value={health.mongo === 'up' ? t('online') : t('offline')}
      />
      <li className="flex items-center justify-between gap-4">
        <span className="text-muted-foreground">{t('dgiiEnvironment')}</span>
        <code className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs">
          {health.dgiiEnvironment}
        </code>
      </li>
    </ul>
  );
}

function StatusRow({ ok, label, value }: { ok: boolean; label: string; value: string }) {
  const Icon = ok ? CheckCircle2 : XCircle;
  return (
    <li className="flex items-center justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span
        className={
          ok
            ? 'flex items-center gap-1.5 text-success'
            : 'flex items-center gap-1.5 text-destructive'
        }
      >
        <Icon className="size-4" aria-hidden />
        {value}
      </span>
    </li>
  );
}
