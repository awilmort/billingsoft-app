import {
  SIMULATION_REQUIREMENTS,
  simulationRequirementIdSchema,
  type SetProgress,
  type SimulationProgress,
} from '@billingsoft/shared';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';

const STATUS_BADGES = {
  pending: 'neutral',
  in_process: 'warning',
  rejected: 'destructive',
  complete: 'success',
} as const;

/** How many documents of one kind DGII has to accept, and how many it has. */
export type KindRow = Pick<
  SimulationProgress['requirements'][number],
  'id' | 'accepted' | 'required' | 'status' | 'messages'
>;

/** What DGII accepted of all the kinds together. */
export function totalsOf(rows: readonly KindRow[]) {
  return {
    accepted: rows.reduce((sum, { accepted, required }) => sum + Math.min(accepted, required), 0),
    total: rows.reduce((sum, { required }) => sum + required, 0),
  };
}

/** The kind of the simulation a document of a test set counts as: DGII sends the same kinds. */
function kindOf({ kind, type }: SetProgress['documents'][number]) {
  const id = kind === 'rfce' ? '32_summary' : type === '32' ? '32_large' : type;
  const parsed = simulationRequirementIdSchema.safeParse(id);
  return parsed.success ? parsed.data : undefined;
}

const ACCEPTED = ['accepted', 'conditionally_accepted'];

/**
 * A test set by kind of document, in the order DGII asks them in. The small consumer invoices are
 * not sent to DGII's services (only their summaries are), so they are not counted.
 */
export function setKindRows(progress: SetProgress | undefined): KindRow[] {
  const sent = (progress?.documents ?? []).filter(({ kind }) => kind !== 'consumer');
  return SIMULATION_REQUIREMENTS.flatMap(({ id }) => {
    const own = sent.filter((document) => kindOf(document) === id);
    if (own.length === 0) return [];
    const rejected = own.filter(({ status }) => status === 'rejected');
    const accepted = own.filter(({ status }) => ACCEPTED.includes(status)).length;
    return [
      {
        id,
        accepted,
        required: own.length,
        status:
          accepted === own.length
            ? 'complete'
            : rejected.length > 0
              ? 'rejected'
              : own.some(({ status }) => status === 'in_process')
                ? 'in_process'
                : 'pending',
        messages: rejected.flatMap(({ key, messages }) => messages.map((m) => `${key}: ${m}`)),
      } satisfies KindRow,
    ];
  });
}

/** Each kind with how many DGII accepted of those it asks for, a bar and what DGII made of it. */
export function KindRows({ rows }: { rows: readonly KindRow[] }) {
  const t = useTranslations('tenant.certification.panels.simulation');
  const kinds = useTranslations('tenant.certification.kinds');
  return (
    <ul className="flex flex-col divide-y text-sm">
      {rows.map(({ id, accepted, required, status, messages }) => (
        <li key={id} className="flex flex-col gap-1 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-foreground">{kinds(id)}</span>
            <span className="inline-flex items-center gap-2">
              {t('count', { accepted, required })}
              <Badge variant={STATUS_BADGES[status]}>
                {status === 'in_process' && <Loader2 className="size-3 animate-spin" aria-hidden />}
                {t(`status.${status}`)}
              </Badge>
            </span>
          </div>
          <progress
            className="h-1.5 w-full"
            max={required}
            value={Math.min(accepted, required)}
            aria-label={t('countLabel', { kind: kinds(id), accepted, required })}
          />
          {messages.length > 0 && (
            <ul className="text-xs text-muted-foreground">
              {messages.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}
