import type { Types } from 'mongoose';
import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { TestClock } from '../../../test/app';
import type { TestP12 } from '../../../test/certificates';
import { useTestDatabase } from '../../../test/database';
import { LocalDataKeys } from '../../../test/dataKeys';
import { FakeDgii } from '../../../test/fakeDgii';
import { createIssuer } from '../../../test/fixtures';
import { verifiesXmlSignature } from '../../../test/xmlSignature';
import { AppError } from '../../lib/errors';
import { createSecretBox } from '../../lib/secretBox';
import { runWithTenant } from '../../tenancy/tenantContext';
import { createCertificateCustody } from '../certificates/certificateCustody';
import { Organization } from '../organizations/organization.model';
import { Certification } from './certification.model';
import {
  automationProgressOf,
  createCertificationAutomation,
  type CertificationAutomation,
} from './certificationAutomation';
import {
  PortalAuthError,
  PortalError,
  PortalExportError,
  PortalUnavailableError,
  type PortalClient,
  type PortalSession,
} from './portalClient';

useTestDatabase();

const RNC = '131000001';
const ACTOR = 'user:65f000000000000000000001';
const logger = pino({ level: 'silent' });
const MINUTE = 60_000;

const applicationXml = (rnc = RNC) =>
  `<?xml version="1.0"?><Postulacion><RNCContribuyente>${rnc}</RNCContribuyente></Postulacion>`;
/** DGII refusing a malformed file: BillingSoft's to fix. */
const MALFORMED =
  '30/10/2026 9:15 — Error en estructura XML falta la etiqueta (RazonSocialProveedor) y su valor correspondiente';
/** DGII refusing the Organization's own records: the Organization's to fix. */
const REPRESENTATIVE =
  '30/10/2026 9:20 — Error: el representante no corresponde al registrado por el contribuyente';
const INFORMATION = '30/10/2026 9:16 — Archivo de postulación recibido';

let clock: TestClock;
let organizationId: Types.ObjectId;
let certificate: TestP12;
let secrets: ReturnType<typeof createSecretBox>;
let portal: { signIn: Mock<PortalClient['signIn']> };
let session: { [K in keyof PortalSession]: Mock<PortalSession[K]> };
let automation: CertificationAutomation;
/** The activity stored when each portal call was made: what the dashboard showed meanwhile. */
let shownDuring: Record<string, string | undefined>;

const inTenant = <T>(work: () => Promise<T>) => runWithTenant(organizationId, work);
const stored = () =>
  inTenant(async () => (await Certification.findOne().select('+portalPassword'))!);
const storedActivity = async () => (await stored()).automation.activity ?? undefined;
const progress = async () => {
  const certification = await stored();
  return automationProgressOf(certification.automation, !!certification.portalPassword);
};

beforeEach(async () => {
  clock = new TestClock(new Date('2026-10-30T12:00:00Z'));
  const dgii = new FakeDgii();
  const custody = createCertificateCustody({
    dataKeys: new LocalDataKeys(),
    logger,
    now: clock.now,
  });
  ({ organizationId, certificate } = await createIssuer(custody, dgii, RNC));
  await Organization.updateOne({ _id: organizationId }, { ambiente: 'certecf' });
  await inTenant(() =>
    Certification.create({ _id: organizationId, startedAt: clock.now(), mode: 'automated' }),
  );

  shownDuring = {};
  const showing = (call: string) => async () => {
    shownDuring[call] = await storedActivity();
  };
  session = {
    status: vi.fn<PortalSession['status']>(async () => {
      await showing('status')();
      return { step: 1, logs: [] };
    }),
    exportApplication: vi.fn<PortalSession['exportApplication']>(async () => {
      await showing('exportApplication')();
      return applicationXml();
    }),
    submitApplication: vi.fn<PortalSession['submitApplication']>(async () => {
      await showing('submitApplication')();
    }),
  };
  portal = {
    signIn: vi.fn<PortalClient['signIn']>(async () => {
      await showing('signIn')();
      return session;
    }),
  };
  secrets = createSecretBox(Buffer.alloc(32, 7).toString('base64'));
  automation = createCertificationAutomation({
    portal,
    secrets,
    custody,
    logger,
    now: clock.now,
  });
});

const savePassword = (password = 'Portal-Clave-1') =>
  inTenant(() => automation.savePortalPassword(password));
const start = () => inTenant(() => automation.start(ACTOR));
/** Starts the automation with a password, ready for the job's first run. */
const started = async () => {
  await savePassword();
  await start();
};
const runDue = () => automation.runDue();

const rejection = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
};

describe('savePortalPassword', () => {
  it('keeps the password sealed', async () => {
    await savePassword('Portal-Clave-1');

    const sealed = (await stored()).portalPassword!;
    expect(sealed).not.toContain('Portal-Clave-1');
    expect(secrets.decrypt(sealed)).toBe('Portal-Clave-1');
  });

  it('replaces the password kept, and clears a refusal of the one before', async () => {
    await started();
    portal.signIn.mockRejectedValueOnce(new PortalAuthError('La DGII no aceptó la contraseña.'));
    await runDue();

    await savePassword('second-2B-pass');

    const certification = await stored();
    expect(secrets.decrypt(certification.portalPassword!)).toBe('second-2B-pass');
    expect(certification.automation.activity).toBeUndefined();
  });

  it('is refused in the guided mode, and before starting', async () => {
    await inTenant(() => Certification.updateOne({}, { mode: 'guided' }));
    expect((await rejection(savePassword())).status).toBe(409);

    await inTenant(() => Certification.deleteMany({}));
    expect((await rejection(savePassword())).status).toBe(409);
  });
});

describe('start', () => {
  it('needs the portal password first', async () => {
    const error = await rejection(start());

    expect(error.status).toBe(409);
    expect(error.message).toContain('contraseña');
  });

  it('needs a certificate that can sign', async () => {
    await savePassword();
    clock.advance(10 * 365 * 24 * 60 * MINUTE);

    expect((await rejection(start())).message).toContain('certificado vigente');
  });

  it('needs the Organization in DGII’s certification environment', async () => {
    await savePassword();
    await Organization.updateOne({ _id: organizationId }, { ambiente: 'testecf' });

    expect((await rejection(start())).status).toBe(409);
  });

  it('says it is starting, at once, before the first run', async () => {
    await started();

    expect(await progress()).toMatchObject({ phase: 'running', activity: 'starting' });
    expect(portal.signIn).not.toHaveBeenCalled();
  });
});

describe('runDue, at step 1', () => {
  /** The first run uploads; then the portal logs `logs` for the step. */
  const uploadedThenLogged = async (...logs: string[]) => {
    await started();
    await runDue();
    session.status.mockResolvedValue({ step: 1, logs });
    clock.advance(MINUTE);
  };

  it('generates the application as the Organization’s own software, signs it and uploads it', async () => {
    await started();

    await runDue();

    expect(portal.signIn).toHaveBeenCalledWith(RNC, 'Portal-Clave-1');
    expect(session.exportApplication).toHaveBeenCalledWith({
      name: 'BillingSoft',
      version: '1',
      receptionHost: 'api.billingsoft.net',
      approvalHost: 'api.billingsoft.net',
    });
    const uploaded = session.submitApplication.mock.calls[0]![0];
    expect(verifiesXmlSignature(uploaded, certificate.certificateDer)).toBe(true);
    expect(await progress()).toMatchObject({
      phase: 'waiting',
      activity: 'awaiting_review',
      portalStep: 1,
      nextCheckAt: new Date(clock.now().getTime() + MINUTE).toISOString(),
    });
  });

  it('says what it is doing in the portal at every moment', async () => {
    await started();

    await runDue();

    expect(shownDuring).toEqual({
      signIn: 'signing_in',
      status: 'reading_step',
      exportApplication: 'generating_application',
      submitApplication: 'uploading_application',
    });
  });

  it('waits for DGII’s review without uploading the application again', async () => {
    await started();
    await runDue();
    clock.advance(MINUTE);

    await runDue();
    clock.advance(30 * MINUTE);
    await runDue();

    expect(session.submitApplication).toHaveBeenCalledTimes(1);
    expect((await progress()).phase).toBe('waiting');
  });

  it('does not check the portal again before it is due', async () => {
    await started();
    await runDue();
    clock.advance(30_000);

    await runDue();

    expect(portal.signIn).toHaveBeenCalledTimes(1);
  });

  it('goes on waiting through messages that are not errors', async () => {
    await uploadedThenLogged(INFORMATION);

    await runDue();

    expect(await progress()).toMatchObject({ phase: 'waiting', activity: 'awaiting_review' });
  });

  it('pays no attention to the step’s messages from before the upload', async () => {
    session.status.mockResolvedValue({ step: 1, logs: [REPRESENTATIVE] });
    await started();
    await runDue();
    clock.advance(MINUTE);

    await runDue();

    expect((await progress()).phase).toBe('waiting');
  });

  it('generates and sends the application again by itself when DGII finds the file malformed', async () => {
    await uploadedThenLogged(MALFORMED);

    await runDue();
    expect(await progress()).toMatchObject({ phase: 'running', activity: 'retrying_application' });
    expect((await progress()).message).toBeUndefined();
    await runDue();

    expect(session.exportApplication).toHaveBeenCalledTimes(2);
    expect(session.submitApplication).toHaveBeenCalledTimes(2);
    expect((await progress()).phase).toBe('waiting');
  });

  it('reports a malformed file DGII refuses again, with its words, as one for support', async () => {
    await uploadedThenLogged(MALFORMED);
    await runDue();
    await runDue();
    session.status.mockResolvedValue({
      step: 1,
      logs: [MALFORMED, INFORMATION, `${MALFORMED} (2)`],
    });
    clock.advance(MINUTE);

    await runDue();

    expect(await progress()).toMatchObject({
      phase: 'blocked',
      activity: 'application_rejected',
      message: `${MALFORMED} (2)`,
      hint: 'support',
    });
    expect(session.submitApplication).toHaveBeenCalledTimes(2);
  });

  it('stops on what only the Organization can fix, with DGII’s words and a hint', async () => {
    await uploadedThenLogged(INFORMATION, REPRESENTATIVE);

    await runDue();

    expect(await progress()).toMatchObject({
      phase: 'blocked',
      activity: 'application_rejected',
      message: REPRESENTATIVE,
      hint: 'representative',
    });
    expect(session.submitApplication).toHaveBeenCalledTimes(1);
    clock.advance(10 * MINUTE);
    await runDue();
    expect(portal.signIn).toHaveBeenCalledTimes(2);
  });

  it('does the step again when the Organization retries after fixing it', async () => {
    await uploadedThenLogged(REPRESENTATIVE);
    await runDue();

    await start();
    await runDue();

    expect(session.submitApplication).toHaveBeenCalledTimes(2);
    expect(await progress()).toMatchObject({ phase: 'waiting', hint: undefined });
  });

  it('continues, after a pause, from where it was', async () => {
    await started();
    await runDue();
    await inTenant(() => automation.pause());
    expect((await progress()).phase).toBe('idle');

    await start();
    await runDue();

    expect(session.submitApplication).toHaveBeenCalledTimes(1);
    expect((await progress()).activity).toBe('awaiting_review');
  });

  it('generates the file again when the portal’s lost a value, before DGII sees it', async () => {
    session.exportApplication
      .mockRejectedValueOnce(new PortalExportError('El archivo no incluye «BillingSoft».'))
      .mockRejectedValueOnce(new PortalExportError('El archivo no incluye «BillingSoft».'));
    await started();

    await runDue();
    expect((await progress()).activity).toBe('retrying_application');
    await runDue();

    expect(session.submitApplication).not.toHaveBeenCalled();
    expect(await progress()).toMatchObject({
      phase: 'blocked',
      activity: 'portal_error',
      hint: 'support',
    });
  });

  it('stops before uploading a file that is not the Organization’s', async () => {
    session.exportApplication.mockResolvedValue(applicationXml('101000002'));
    await started();

    await runDue();

    expect(session.submitApplication).not.toHaveBeenCalled();
    expect(await progress()).toMatchObject({
      phase: 'blocked',
      activity: 'portal_error',
      hint: 'support',
    });
    expect((await progress()).message).toContain('no es de la organización');
  });
});

describe('runDue, at other steps', () => {
  it('stops at a step it does not automate yet, saying which', async () => {
    session.status.mockResolvedValue({ step: 2, logs: [] });
    await started();

    await runDue();

    expect(await progress()).toMatchObject({
      phase: 'blocked',
      activity: 'step_not_automated',
      portalStep: 2,
    });
    expect(session.exportApplication).not.toHaveBeenCalled();
  });

  it('is complete at the portal’s last step, and forgets the password', async () => {
    session.status.mockResolvedValue({ step: 15, logs: [] });
    await started();

    await runDue();

    const certification = await stored();
    expect(certification.portalPassword).toBeUndefined();
    expect(automationProgressOf(certification.automation, false)).toMatchObject({
      phase: 'complete',
      activity: 'finished',
      portalStep: 15,
    });
  });
});

describe('runDue, when something fails', () => {
  it('forgets a password the portal refuses, and asks for the right one', async () => {
    await started();
    portal.signIn.mockRejectedValue(new PortalAuthError('La DGII no aceptó la contraseña.'));

    await runDue();

    expect(await progress()).toMatchObject({
      phase: 'needs_password',
      activity: 'password_rejected',
      message: 'La DGII no aceptó la contraseña.',
    });
  });

  it('signs in again later when the portal ends the session, keeping the password', async () => {
    await started();
    session.status.mockRejectedValueOnce(
      new PortalUnavailableError('El portal de la DGII cerró la sesión.'),
    );

    await runDue();
    expect(await progress()).toMatchObject({ phase: 'waiting', activity: 'portal_unreachable' });
    clock.advance(30_000);
    await runDue();

    expect(portal.signIn).toHaveBeenCalledTimes(2);
    expect(session.submitApplication).toHaveBeenCalledTimes(1);
    expect((await stored()).portalPassword).toBeDefined();
  });

  it('retries a portal that cannot be reached later, waiting longer each time', async () => {
    await started();
    portal.signIn.mockRejectedValue(new PortalUnavailableError('No se pudo conectar.'));

    await runDue();
    expect(await progress()).toMatchObject({
      phase: 'waiting',
      activity: 'portal_unreachable',
      nextCheckAt: new Date(clock.now().getTime() + 30_000).toISOString(),
    });
    clock.advance(30_000);
    await runDue();

    expect(portal.signIn).toHaveBeenCalledTimes(2);
    expect((await progress()).nextCheckAt).toBe(
      new Date(clock.now().getTime() + 60_000).toISOString(),
    );
  });

  it('tells the Organization once the portal failed too many times in a row', async () => {
    await started();
    portal.signIn.mockRejectedValue(new PortalUnavailableError('No se pudo conectar.'));

    for (let attempt = 0; attempt < 5; attempt++) {
      await runDue();
      clock.advance(10 * MINUTE);
    }

    expect(await progress()).toMatchObject({
      phase: 'blocked',
      activity: 'portal_unreachable',
      message: 'No se pudo conectar.',
      hint: 'portal_down',
    });
  });

  it('counts failures in a row only: a run that reaches the portal starts over', async () => {
    await started();
    portal.signIn.mockRejectedValueOnce(new PortalUnavailableError('No se pudo conectar.'));
    await runDue();
    clock.advance(MINUTE);

    await runDue();

    expect((await stored()).automation.failures).toBe(0);
  });

  it('stops with the portal’s words and a hint when it refuses something', async () => {
    await started();
    session.exportApplication.mockRejectedValue(
      new PortalError(
        'El portal no generó el archivo de la postulación: Error, datos del representante incompletos',
      ),
    );

    await runDue();

    expect(await progress()).toMatchObject({
      phase: 'blocked',
      activity: 'portal_error',
      message:
        'El portal no generó el archivo de la postulación: Error, datos del representante incompletos',
      hint: 'representative',
    });
    expect((await stored()).portalPassword).toBeDefined();
  });

  it('stops with a general message on an unexpected failure', async () => {
    await started();
    session.status.mockRejectedValue(new Error('boom'));

    await runDue();

    expect(await progress()).toMatchObject({
      phase: 'blocked',
      activity: 'portal_error',
      hint: 'support',
    });
    expect((await progress()).message).not.toContain('boom');
  });
});

describe('runDue, with others at work', () => {
  it('leaves an automation another run holds', async () => {
    await started();
    await inTenant(() =>
      Certification.updateOne(
        {},
        { 'automation.lockedUntil': new Date(clock.now().getTime() + MINUTE) },
      ),
    );

    await runDue();

    expect(portal.signIn).not.toHaveBeenCalled();
  });

  it('records nothing of a run the Organization paused meanwhile', async () => {
    await started();
    session.exportApplication.mockImplementation(async () => {
      await inTenant(() => automation.pause());
      return applicationXml();
    });

    await runDue();

    const certification = await stored();
    expect(certification.automation.phase).toBe('idle');
    expect(certification.automation.lockedUntil).toBeUndefined();
  });

  it('leaves alone an Organization that went back to the guided mode', async () => {
    await started();
    await inTenant(() => Certification.updateOne({}, { mode: 'guided' }));

    await runDue();

    expect(portal.signIn).not.toHaveBeenCalled();
  });
});
