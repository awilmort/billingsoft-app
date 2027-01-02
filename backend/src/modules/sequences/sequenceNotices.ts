import { ECF_TYPE_RULES, type EcfType } from '@billingsoft/shared';
import type { EmailMessage, EmailSender } from '../../lib/email';
import { crossedThreshold } from '../../lib/expiryThreshold';
import type { Logger } from '../../lib/logger';
import type { OrganizationDocument } from '../../tenancy/organizationResolution';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { noticeRecipients } from '../memberships/noticeRecipients';
import { IN_PRODUCTION } from '../organizations/environment';
import { Organization } from '../organizations/organization.model';
import type { WebhookEmitter } from '../webhooks/webhooks.service';
import { Sequence } from './sequence.model';
import {
  healthByType,
  type SequenceDocument,
  type Sequences,
  type SequenceState,
} from './sequences.service';

/**
 * Tells an Organization in production that it is about to be unable to issue a type, or already is:
 * its e-NCF numbers run low or out, or its last valid range is about to expire or has. Each notice is
 * given once per range. The users who may manage its ranges (`billing.sequences.manage`) get one
 * e-mail with everything due, since DGII's ranges all expire on a 31 December. A partner's customer
 * is never e-mailed (`noticeRecipients`): its partner hears through the webhook, of expiry here
 * (`sequence.expiring`) and of numbers running out when they are allocated (`sequence.low`).
 */
export const SEQUENCE_EXPIRY_DAYS = [30, 14, 7, 1] as const;

const ACTOR = 'system:sequence-notices';

/** Something to tell about one type. `range` is its newest, which remembers what was told. */
export type SequenceNotice = { documentType: EcfType; range: SequenceDocument } & (
  | { kind: 'low'; remaining: number }
  | { kind: 'exhausted' }
  | { kind: 'expiring'; expiresOn: string; daysLeft: number }
  | { kind: 'expired'; expiresOn: string }
);

/** The notices that hold at `at` for an Organization whose ranges are `states`, given or not. */
export function noticesOf(states: SequenceState[], at: Date): SequenceNotice[] {
  return healthByType(states).flatMap(({ documentType, remaining, health }): SequenceNotice[] => {
    const ofType = states.filter(({ sequence }) => sequence.documentType === documentType);
    const newest = ofType.reduce((latest, state) =>
      state.sequence.createdAt >= latest.sequence.createdAt ? state : latest,
    );
    const about = { documentType, range: newest.sequence };

    if (health === 'none') {
      const { expiresOn } = newest.sequence;
      // Numbers left that cannot be used: it was the date that ended it.
      return newest.remaining > 0 && expiresOn
        ? [{ ...about, kind: 'expired', expiresOn }]
        : [{ ...about, kind: 'exhausted' }];
    }

    const notices: SequenceNotice[] = [];
    if (health === 'low') notices.push({ ...about, kind: 'low', remaining });
    // While a later range is valid the type can still be issued: only the last one to expire counts.
    const last = ofType
      .filter(({ usable }) => usable)
      .reduce((latest, state) =>
        (state.sequence.expiresOn ?? '') > (latest.sequence.expiresOn ?? '') ? state : latest,
      ).sequence;
    if (last.expiresOn && last.expiresAt) {
      const daysLeft = crossedThreshold(SEQUENCE_EXPIRY_DAYS, last.expiresAt, at);
      if (daysLeft) {
        notices.push({ ...about, kind: 'expiring', expiresOn: last.expiresOn, daysLeft });
      }
    }
    return notices;
  });
}

/** How a notice is remembered on its range: each days-before-expiry threshold is its own. */
const keyOf = (notice: SequenceNotice): string =>
  notice.kind === 'expiring' ? `expiring:${notice.daysLeft}` : notice.kind;

const longDate = (date: string): string =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('es-DO', { dateStyle: 'long', timeZone: 'UTC' });

function describe(notice: SequenceNotice): string {
  switch (notice.kind) {
    case 'low':
      return `quedan ${notice.remaining} números.`;
    case 'exhausted':
      return 'se agotaron los números. Ya no puede emitir comprobantes de este tipo.';
    case 'expiring':
      return `el rango vence el ${longDate(notice.expiresOn)}. Después no podrá emitir comprobantes de este tipo.`;
    case 'expired':
      return `el rango venció el ${longDate(notice.expiresOn)}. Ya no puede emitir comprobantes de este tipo.`;
  }
}

function noticeEmail(to: string, organization: string, notices: SequenceNotice[]): EmailMessage {
  const stopped = notices.some(({ kind }) => kind === 'exhausted' || kind === 'expired');
  return {
    to,
    subject: stopped
      ? `${organization} se quedó sin secuencias e-NCF disponibles`
      : `Las secuencias e-NCF de ${organization} están por agotarse o vencer`,
    text: [
      `Estado de las secuencias e-NCF de ${organization}:`,
      '',
      ...notices.map(
        (notice) =>
          `- Tipo ${notice.documentType} (${ECF_TYPE_RULES[notice.documentType].name}): ${describe(notice)}`,
      ),
      '',
      'Solicite a la DGII un rango nuevo y regístrelo en BillingSoft, en la sección Secuencias.',
    ].join('\n'),
  };
}

export interface SequenceNoticesDependencies {
  sequences: Pick<Sequences, 'list'>;
  emailSender: EmailSender;
  events: WebhookEmitter;
  logger: Logger;
  now: () => Date;
}

export function createSequenceNotices({
  sequences,
  emailSender,
  events,
  logger,
  now,
}: SequenceNoticesDependencies) {
  /** Marks `notice` as given; false when it already was, by an earlier run or another instance. */
  async function claim(notice: SequenceNotice): Promise<boolean> {
    const key = keyOf(notice);
    const claimed = await Sequence.updateOne(
      { _id: notice.range._id, noticesGiven: { $ne: key } },
      { $addToSet: { noticesGiven: key } },
    );
    return claimed.modifiedCount > 0;
  }

  const release = (notice: SequenceNotice) =>
    Sequence.updateOne({ _id: notice.range._id }, { $pull: { noticesGiven: keyOf(notice) } });

  /** Gives the current tenant's `organization` the notices it has not been given yet. */
  async function notify(organization: OrganizationDocument): Promise<void> {
    const due: SequenceNotice[] = [];
    try {
      for (const notice of noticesOf(await sequences.list(), now())) {
        if (await claim(notice)) due.push(notice);
      }
      if (due.length === 0) return;

      const to = await noticeRecipients(organization, 'billing.sequences.manage');
      for (const address of to) {
        await emailSender.send(noticeEmail(address, organization.razonSocial, due));
      }
      for (const notice of due) {
        if (notice.kind !== 'expiring' && notice.kind !== 'expired') continue;
        await events.emit('sequence.expiring', {
          documentType: notice.documentType,
          expiresOn: notice.expiresOn,
          daysLeft: notice.kind === 'expiring' ? notice.daysLeft : 0,
          expired: notice.kind === 'expired',
        });
      }
      logger.info(
        {
          organizationId: String(organization._id),
          notices: due.map((notice) => `${notice.documentType}:${keyOf(notice)}`),
          recipients: to.length,
        },
        'Sequence notices given',
      );
    } catch (err) {
      // Not given: allow the next run to try again.
      for (const notice of due) await release(notice);
      throw err;
    }
  }

  return {
    /** The job: looks at every Organization in production. One that fails does not stop the rest. */
    async sendDue(): Promise<void> {
      const organizations = await runAsPlatform(
        { reason: 'list the Organizations to give sequence notices', actor: ACTOR, logger },
        () => Organization.find(IN_PRODUCTION),
      );
      for (const organization of organizations) {
        try {
          await runWithTenant(organization._id, () => notify(organization));
        } catch (err) {
          logger.error(
            { err, organizationId: String(organization._id) },
            'Sequence notices failed',
          );
        }
      }
    },
  };
}
