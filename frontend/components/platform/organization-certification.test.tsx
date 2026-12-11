/** @vitest-environment jsdom */
import {
  CERTIFICATION_STAGES,
  SIMULATION_REQUIREMENTS,
  type CertificationState,
  type PlatformOrganization,
} from '@billingsoft/shared';
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubApi } from '@/test/api-stub';
import { renderWithProviders } from '@/test/render';
import { OrganizationCertification } from './organization-certification';

afterEach(() => {
  vi.unstubAllGlobals();
});

const ID = '0123456789abcdef01234567';
const ORGANIZATION: PlatformOrganization = {
  id: ID,
  razonSocial: 'Hotel Ejemplo SRL',
  rnc: '131000001',
  plan: 'essential',
  billingInterval: 'monthly',
  ambiente: 'certecf',
  onboardingStatus: 'pending',
  isActive: true,
  createdAt: '2026-10-06T12:00:00.000Z',
};

/** An Organization that started in the wizard, at its first stage. */
function stateFor(overrides: Partial<CertificationState> = {}): CertificationState {
  return {
    started: true,
    environment: 'certecf',
    mode: 'guided',
    hasPortalPassword: false,
    automation: { phase: 'needs_password' },
    certificateReady: true,
    stages: CERTIFICATION_STAGES.map((stage, index) => ({
      stage,
      status: index === 0 ? 'current' : 'upcoming',
      markedComplete: false,
      confirmations: [],
    })),
    simulation: {
      phase: 'ready',
      requirements: SIMULATION_REQUIREMENTS.map(({ id, required }) => ({
        id,
        required,
        accepted: 0,
        status: 'pending',
        messages: [],
      })),
    },
    forms: { softwareName: 'BillingSoft', softwareVersion: '1', receptionUrl: '', approvalUrl: '' },
    ...overrides,
  };
}

function show(state: CertificationState) {
  stubApi({
    [`/api/platform/organizations/${ID}`]: { status: 200, body: { organization: ORGANIZATION } },
    [`/api/platform/organizations/${ID}/certification`]: { status: 200, body: state },
  });
  renderWithProviders(<OrganizationCertification id={ID} />);
}

describe('OrganizationCertification', () => {
  it('says the Organization has not started, with its certificate and environment', async () => {
    show(stateFor({ started: false, environment: 'testecf', certificateReady: false }));

    expect(await screen.findByText(/todavía no ha iniciado/)).toBeTruthy();
    expect(await screen.findByText('Hotel Ejemplo SRL')).toBeTruthy();
    expect(screen.getByText('Sin iniciar')).toBeTruthy();
    expect(screen.getByText('No tiene uno vigente')).toBeTruthy();
    expect(screen.getByText('Pruebas (testecf)')).toBeTruthy();
    expect(screen.queryByText('Etapas')).toBeNull();
  });

  it('follows a guided certification stage by stage, with the confirmations still missing', async () => {
    show(
      stateFor({
        stages: CERTIFICATION_STAGES.map((stage, index) => ({
          stage,
          status: index < 1 ? 'done' : index === 1 ? 'current' : 'upcoming',
          markedComplete: false,
          confirmations:
            index === 1
              ? [
                  { key: 'application_accepted', done: true },
                  { key: 'ofv_ready', done: false },
                ]
              : [],
        })),
      }),
    );

    expect(await screen.findByText('Asistente paso a paso')).toBeTruthy();
    expect(screen.getByText('En curso', { selector: 'span' })).toBeTruthy();
    expect(screen.getByText('1 de 8 etapas completadas')).toBeTruthy();
    expect(screen.getByText('Confirmaciones de la organización: 1 de 2')).toBeTruthy();
    expect(screen.queryByText('Proceso automático')).toBeNull();
  });

  it('shows what the automated process is doing, what DGII accepted and the portal password', async () => {
    show(
      stateFor({
        mode: 'automated',
        hasPortalPassword: true,
        automation: { phase: 'waiting', activity: 'sending_test_set', portalStep: 2 },
        dataSet: {
          phase: 'sending',
          documents: [
            { key: 'E310000000001', kind: 'ecf', type: '31', status: 'accepted', messages: [] },
            { key: 'E310000000002', kind: 'ecf', type: '31', status: 'in_process', messages: [] },
          ],
        },
      }),
    );

    expect(await screen.findByText('Proceso automático')).toBeTruthy();
    expect(screen.getByText('Guardada')).toBeTruthy();
    expect(screen.getByText(/Enviando los comprobantes de prueba a la DGII \(1 de 2/)).toBeTruthy();
    expect(screen.getByText('En curso', { selector: 'span[data-slot="badge"]' })).toBeTruthy();
    const data = screen.getByRole('heading', { name: 'Set de datos' }).parentElement!;
    expect(within(data).getByText('1 de 2 comprobantes aceptados por la DGII')).toBeTruthy();
  });

  it('shows DGII’s own words and the way forward when the automation is blocked', async () => {
    show(
      stateFor({
        mode: 'automated',
        hasPortalPassword: true,
        automation: {
          phase: 'blocked',
          activity: 'application_rejected',
          portalStep: 1,
          message: 'El representante no coincide.',
          hint: 'representative',
        },
      }),
    );

    expect(await screen.findByText(/El representante no coincide\./)).toBeTruthy();
    expect(screen.getByText(/Actualice los datos de su representante/)).toBeTruthy();
    expect(screen.getByText('Requiere atención')).toBeTruthy();
  });

  it('says a finished process still waits for an operator to move the Organization to production', async () => {
    show(
      stateFor({
        mode: 'automated',
        automation: { phase: 'complete', activity: 'finished', portalStep: 15 },
      }),
    );

    expect(
      await screen.findByText(/sigue en el ambiente de certificación \(certecf\)/),
    ).toBeTruthy();
    expect(screen.getByText('Completada', { selector: '[data-slot="badge"]' })).toBeTruthy();
    expect(screen.getByText('Certificación (certecf)')).toBeTruthy();
  });

  it('only says an Organization in production is authorized, without its stages', async () => {
    show(stateFor({ environment: 'ecf' }));

    expect(await screen.findByText(/emite comprobantes con valor fiscal/)).toBeTruthy();
    expect(screen.getByText('Certificada')).toBeTruthy();
    expect(screen.queryByText('Etapas')).toBeNull();
  });

  it('says what went wrong when the certification cannot be read', async () => {
    stubApi({
      [`/api/platform/organizations/${ID}`]: { status: 200, body: { organization: ORGANIZATION } },
    });
    renderWithProviders(<OrganizationCertification id={ID} />);

    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});
