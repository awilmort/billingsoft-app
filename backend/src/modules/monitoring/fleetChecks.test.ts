import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestP12, TEST_P12_PASSWORD } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { createOrganization, createUser } from '../../../test/fixtures';
import { runAsPlatform, runWithTenant } from '../../tenancy/tenantContext';
import { createCertificateCustody } from '../certificates/certificateCustody';
import { Sequence } from '../sequences/sequence.model';
import { createSequences } from '../sequences/sequences.service';
import { WebhookDeliveryRecord } from '../webhooks/webhook.model';
import { Organization } from '../organizations/organization.model';
import { createFleetChecks, MAX_WEBHOOK_FAILURE_RATE, WEBHOOK_MIN_DELIVERIES } from './fleetChecks';
import { userActor } from '../../lib/actor';

useTestDatabase();

const logger = pino({ level: 'silent' });
const DAY = 24 * 60 * 60 * 1000;
/** The test certificates are valid from 2026-10-06 for a year (test/certificates.ts). */
let now: Date;
let checks: ReturnType<typeof createFleetChecks>;
let alfa: Types.ObjectId;
let beta: Types.ObjectId;

beforeEach(async () => {
  now = new Date('2026-10-22T12:00:00Z');
  checks = createFleetChecks({ logger, now: () => now });
  alfa = await createOrganization('131000001', 'Alfa SRL', { ambiente: 'ecf' });
  beta = await createOrganization('131000002', 'Beta SRL', { ambiente: 'ecf' });
});

describe('sequence alerts', () => {
  const sequences = () => createSequences({ logger, now: () => now });
  const record = (organizationId: Types.ObjectId, rangeEnd: number, documentType = '32' as const) =>
    runWithTenant(organizationId, () =>
      sequences().record({ documentType, rangeStart: 1, rangeEnd }),
    );
  const use = (organizationId: Types.ObjectId, count: number) =>
    runWithTenant(organizationId, () => Sequence.updateOne({}, { $inc: { next: count } }));

  it('says nothing about ranges with plenty left', async () => {
    await record(alfa, 1_000);
    expect(await checks.sequenceAlerts()).toEqual([]);
  });

  it('warns at 10% left, naming the Organization, type and what is left', async () => {
    await record(alfa, 1_000);
    await use(alfa, 910);

    expect(await checks.sequenceAlerts()).toMatchObject([
      {
        key: `sequence:${String(alfa)}:32`,
        severity: 'warning',
        title: expect.stringContaining('Alfa SRL') as string,
        detail: expect.stringContaining('90 números') as string,
      },
    ]);
  });

  it('is critical when nothing is left, and one Organization’s ranges never count for another', async () => {
    await record(alfa, 10);
    await use(alfa, 10);
    await record(beta, 1_000);

    const alerts = await checks.sequenceAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      key: `sequence:${String(alfa)}:32`,
      severity: 'critical',
    });
  });

  it('counts every usable range of a type together, so a new range clears the alert', async () => {
    await record(alfa, 10);
    await use(alfa, 10);
    expect(await checks.sequenceAlerts()).toHaveLength(1);

    await runWithTenant(alfa, () =>
      sequences().record({ documentType: '32', rangeStart: 11, rangeEnd: 1_010 }),
    );
    expect(await checks.sequenceAlerts()).toEqual([]);
  });

  it('leaves out Organizations not in production', async () => {
    const testing = await createOrganization('131000003', 'Gamma SRL');
    await record(testing, 10);
    await use(testing, 10);

    expect(await checks.sequenceAlerts()).toEqual([]);
  });

  it('leaves inactive Organizations out', async () => {
    await record(alfa, 10);
    await use(alfa, 10);
    await runAsPlatform({ reason: 'test', actor: 'test', logger }, () =>
      Organization.updateOne({ _id: alfa }, { isActive: false }),
    );

    expect(await checks.sequenceAlerts()).toEqual([]);
  });
});

describe('certificate alerts', () => {
  async function upload(organizationId: Types.ObjectId): Promise<Date> {
    const custody = createCertificateCustody({
      dataKeys: new LocalDataKeys(),
      logger,
      now: () => now,
    });
    const uploadedBy = await createUser(`admin-${String(organizationId)}@example.com`);
    const uploaded = await runWithTenant(organizationId, () =>
      custody.upload({
        p12: createTestP12({ keyName: String(organizationId) }).p12,
        password: TEST_P12_PASSWORD,
        uploadedBy: userActor(uploadedBy),
      }),
    );
    return uploaded.validTo;
  }

  it('says nothing about a certificate with more than 30 days left', async () => {
    const validTo = await upload(alfa);
    now = new Date(validTo.getTime() - 31 * DAY);
    expect(await checks.certificateAlerts()).toEqual([]);
  });

  it('warns inside the 30 days, goes critical in the last 7, and again once expired', async () => {
    const validTo = await upload(alfa);

    now = new Date(validTo.getTime() - 20 * DAY);
    expect(await checks.certificateAlerts()).toMatchObject([
      {
        key: `certificate:${String(alfa)}`,
        severity: 'warning',
        title: 'El certificado de Alfa SRL vence en 20 días',
      },
    ]);

    now = new Date(validTo.getTime() - 5 * DAY);
    expect(await checks.certificateAlerts()).toMatchObject([{ severity: 'critical' }]);

    now = new Date(validTo.getTime() + DAY);
    expect(await checks.certificateAlerts()).toMatchObject([
      { severity: 'critical', title: 'El certificado de Alfa SRL está vencido' },
    ]);
  });

  it('leaves out Organizations not in production', async () => {
    const validTo = await upload(await createOrganization('131000003', 'Gamma SRL'));
    now = new Date(validTo.getTime() + DAY);

    expect(await checks.certificateAlerts()).toEqual([]);
  });

  it('reports each Organization on its own certificate', async () => {
    const validTo = await upload(alfa);
    await upload(beta);
    now = new Date(validTo.getTime() - 10 * DAY);

    const alerts = await checks.certificateAlerts();
    expect(alerts.map((alert) => alert.key).sort()).toEqual(
      [`certificate:${String(alfa)}`, `certificate:${String(beta)}`].sort(),
    );
  });
});

describe('webhook alerts', () => {
  // Deliveries are stamped with the real clock when stored.
  beforeEach(() => {
    now = new Date();
  });

  async function deliveries(
    organizationId: Types.ObjectId,
    status: 'pending' | 'delivered' | 'failed',
    count: number,
  ) {
    await runWithTenant(organizationId, async () => {
      for (let i = 0; i < count; i += 1) {
        await WebhookDeliveryRecord.create({
          eventId: `${status}-${String(organizationId)}-${i}`,
          type: 'document.accepted',
          body: '{}',
          url: 'https://example.com/hook',
          status,
        });
      }
    });
  }

  it('says nothing about few deliveries, however many failed', async () => {
    await deliveries(alfa, 'failed', WEBHOOK_MIN_DELIVERIES - 1);
    expect(await checks.webhookAlerts()).toEqual([]);
  });

  it('says nothing while failures stay below the limit', async () => {
    await deliveries(alfa, 'delivered', 16);
    await deliveries(alfa, 'failed', 4);
    expect(4 / 20).toBeLessThan(MAX_WEBHOOK_FAILURE_RATE);
    expect(await checks.webhookAlerts()).toEqual([]);
  });

  it('warns when too large a share fails for good, naming the worst Organizations', async () => {
    await deliveries(alfa, 'delivered', 10);
    await deliveries(alfa, 'failed', 5);
    await deliveries(beta, 'failed', 3);

    const [alert, ...rest] = await checks.webhookAlerts();
    expect(rest).toEqual([]);
    expect(alert).toMatchObject({ key: 'webhooks:failure-rate', severity: 'warning' });
    expect(alert!.detail).toContain('8 de 18');
    expect(alert!.detail).toContain('Alfa SRL (RNC 131000001): 5; Beta SRL (RNC 131000002): 3');
  });

  it('ignores deliveries still pending and those that ended more than a day ago', async () => {
    await deliveries(alfa, 'pending', 30);
    await deliveries(alfa, 'failed', 30);
    now = new Date(Date.now() + 2 * DAY);

    expect(await checks.webhookAlerts()).toEqual([]);
  });
});
