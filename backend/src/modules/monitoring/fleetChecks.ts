import type { Types } from 'mongoose';
import type { Logger } from '../../lib/logger';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { Certificate } from '../certificates/certificate.model';
import { certificateState, EXPIRY_WARNING_DAYS } from '../certificates/certificateState';
import { IN_PRODUCTION } from '../organizations/environment';
import { Organization } from '../organizations/organization.model';
import { createSequences, healthByType } from '../sequences/sequences.service';
import { WebhookDeliveryRecord } from '../webhooks/webhook.model';
import type { Alert } from './alerts';

const DAY_MS = 24 * 60 * 60 * 1000;
const ACTOR = 'system:monitoring';

/** A certificate this close to expiry, or past it, is critical: renewal takes a CA days. */
const CRITICAL_CERTIFICATE_DAYS = 7;
/** The webhook deliveries judged: those that ended in the last day. */
const WEBHOOK_WINDOW_MS = DAY_MS;
/** Fewer ended deliveries than this say nothing about a rate. */
export const WEBHOOK_MIN_DELIVERIES = 10;
/** This share of ended deliveries failing, or more, is an alert. */
export const MAX_WEBHOOK_FAILURE_RATE = 0.25;
/** How many Organizations an alert names. */
const NAMED_ORGANIZATIONS = 5;

export interface FleetChecksDependencies {
  logger: Logger;
  now: () => Date;
}

const label = (organization: { razonSocial: string; rnc: string }) =>
  `${organization.razonSocial} (RNC ${organization.rnc})`;

/**
 * The checks that look across every Organization (implementation plan 12.1): e-NCF ranges running
 * out, signing certificates about to expire, and webhooks that cannot be delivered. Each returns
 * the alerts that hold now. The first two are the customers' own affairs, listed for support and
 * only of those in production; they are told by `sequenceNotices.ts` and `expiryWarnings.ts`.
 */
export function createFleetChecks({ logger, now }: FleetChecksDependencies) {
  const sequences = createSequences({ logger, now });
  const platform = <T>(reason: string, fn: () => Promise<T>) =>
    runAsPlatform({ reason, actor: ACTOR, logger }, fn);

  const activeOrganizations = () =>
    platform('list the active Organizations to monitor', () =>
      Organization.find({ isActive: true }),
    );
  const productionOrganizations = () =>
    platform('list the Organizations in production to monitor', () =>
      Organization.find(IN_PRODUCTION).sort({ razonSocial: 1 }),
    );

  return {
    /** Each type whose ranges are `low` (10% left) or `none` (nothing can number a document). */
    async sequenceAlerts(): Promise<Alert[]> {
      const alerts: Alert[] = [];
      for (const organization of await productionOrganizations()) {
        const states = await runWithTenant(organization._id, sequences.list);
        for (const { documentType, remaining, expiresOn, health } of healthByType(states)) {
          if (health === 'ok') continue;
          const exhausted = health === 'none';
          alerts.push({
            key: `sequence:${String(organization._id)}:${documentType}`,
            severity: exhausted ? 'critical' : 'warning',
            title: exhausted
              ? `Sin números e-NCF de tipo ${documentType} para ${organization.razonSocial}`
              : `Quedan pocos números e-NCF de tipo ${documentType} para ${organization.razonSocial}`,
            detail: exhausted
              ? `${label(organization)} no puede emitir comprobantes de tipo ${documentType}: sus rangos autorizados se agotaron o vencieron. Debe solicitar a la DGII un rango nuevo y registrarlo en Secuencias.`
              : `${label(organization)} tiene ${remaining} números e-NCF de tipo ${documentType}${expiresOn ? ` (el rango vence el ${expiresOn})` : ''}. Debe solicitar a la DGII un rango nuevo antes de que se agoten.`,
          });
        }
      }
      return alerts;
    },

    /** Each active certificate that expires within the dashboard's 30-day notice, or has expired. */
    async certificateAlerts(): Promise<Alert[]> {
      const at = now();
      const within = new Date(at.getTime() + EXPIRY_WARNING_DAYS * DAY_MS);
      const certificates = await platform('find certificates about to expire', () =>
        Certificate.find({ status: 'active', validTo: { $lte: within } }),
      );
      const organizations = new Map(
        (await productionOrganizations()).map((organization) => [
          String(organization._id),
          organization,
        ]),
      );
      const alerts: Alert[] = [];
      for (const certificate of certificates) {
        const organization = organizations.get(String(certificate.organizationId));
        if (!organization) continue;
        const expired = certificateState(certificate, at) === 'expired';
        const daysLeft = Math.ceil((certificate.validTo.getTime() - at.getTime()) / DAY_MS);
        alerts.push({
          key: `certificate:${String(certificate.organizationId)}`,
          severity: expired || daysLeft <= CRITICAL_CERTIFICATE_DAYS ? 'critical' : 'warning',
          title: expired
            ? `El certificado de ${organization.razonSocial} está vencido`
            : `El certificado de ${organization.razonSocial} vence en ${daysLeft} días`,
          detail: expired
            ? `${label(organization)} no puede firmar ni emitir comprobantes desde el ${certificate.validTo.toISOString().slice(0, 10)}. Debe subir un certificado vigente.`
            : `El certificado de ${label(organization)} vence el ${certificate.validTo.toISOString().slice(0, 10)}. Debe renovarlo antes de esa fecha.`,
        });
      }
      return alerts;
    },

    /** A share of the day's ended webhook deliveries failing for good, across all Organizations. */
    async webhookAlerts(): Promise<Alert[]> {
      const since = new Date(now().getTime() - WEBHOOK_WINDOW_MS);
      const perOrganization = await platform('measure webhook delivery failures', () =>
        WebhookDeliveryRecord.aggregate<{
          _id: Types.ObjectId;
          delivered: number;
          failed: number;
        }>([
          { $match: { updatedAt: { $gte: since }, status: { $in: ['delivered', 'failed'] } } },
          {
            $group: {
              _id: '$organizationId',
              delivered: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } },
              failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } },
            },
          },
        ]),
      );
      const delivered = perOrganization.reduce((sum, row) => sum + row.delivered, 0);
      const failed = perOrganization.reduce((sum, row) => sum + row.failed, 0);
      const ended = delivered + failed;
      if (ended < WEBHOOK_MIN_DELIVERIES || failed / ended < MAX_WEBHOOK_FAILURE_RATE) return [];

      const names = new Map(
        (await activeOrganizations()).map((organization) => [
          String(organization._id),
          organization,
        ]),
      );
      const worst = perOrganization
        .filter((row) => row.failed > 0)
        .sort((a, b) => b.failed - a.failed)
        .slice(0, NAMED_ORGANIZATIONS)
        .map((row) => {
          const organization = names.get(String(row._id));
          return `${organization ? label(organization) : String(row._id)}: ${row.failed}`;
        });
      return [
        {
          key: 'webhooks:failure-rate',
          severity: 'warning',
          title: 'Muchas entregas de webhooks fallan',
          detail: `${failed} de ${ended} entregas de webhooks de las últimas 24 horas (${((failed / ended) * 100).toFixed(0)}%) agotaron sus reintentos. Más fallidas: ${worst.join('; ')}. Si no es un solo cliente, revise la red de salida de la API.`,
        },
      ];
    },
  };
}

export type FleetChecks = ReturnType<typeof createFleetChecks>;
