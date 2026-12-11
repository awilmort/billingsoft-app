/** @vitest-environment jsdom */
import type { PlatformOnboarding } from '@billingsoft/shared';
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OnboardingBoard } from '@/components/platform/onboarding-board';
import { stubApi } from '@/test/api-stub';
import { renderAsTenantPage, renderWithProviders } from '@/test/render';
import { OnboardingBanner } from './onboarding-banner';
import { OnboardingView } from './onboarding-view';

afterEach(() => {
  vi.unstubAllGlobals();
});

const steps = (done: boolean[]) =>
  (['profile', 'certificate', 'sequences', 'first_document'] as const).map((step, i) => ({
    step,
    done: done[i]!,
  }));

describe('onboarding', () => {
  it('shows what is left with where to do it', async () => {
    stubApi({
      '/api/onboarding': {
        status: 200,
        body: { steps: steps([true, true, false, false]), complete: false, inProduction: true },
      },
    });
    renderAsTenantPage(<OnboardingView />);

    const sequences = (await screen.findByText('Secuencias')).closest('li')!;
    expect(
      within(sequences).getByRole('link', { name: 'Ir a Secuencias' }).getAttribute('href'),
    ).toBe('/secuencias');
    // A step that is done asks for nothing.
    const certificate = screen.getByText('Certificado digital').closest('li')!;
    expect(within(certificate).queryByRole('link')).toBeNull();
  });

  it('offers the way on from the home while steps remain, and falls silent once complete', async () => {
    stubApi({
      '/api/onboarding': {
        status: 200,
        body: { steps: steps([true, true, true, false]), complete: false, inProduction: true },
      },
    });
    const { unmount } = renderAsTenantPage(<OnboardingBanner />);
    expect(await screen.findByText(/Falta 1 paso/)).toBeDefined();
    expect(screen.getByRole('link', { name: 'Continuar' }).getAttribute('href')).toBe(
      '/primeros-pasos',
    );
    unmount();

    stubApi({
      '/api/onboarding': {
        status: 200,
        body: { steps: steps([true, true, true, true]), complete: true, inProduction: true },
      },
    });
    const { container } = renderAsTenantPage(<OnboardingBanner />);
    await vi.waitFor(() => expect(container.textContent).toBe(''));
  });

  it('says the production steps wait for DGII’s approval of the certification, and does not count them', async () => {
    const body = { steps: steps([true, true, false, false]), complete: false, inProduction: false };
    stubApi({ '/api/onboarding': { status: 200, body } });
    const { unmount } = renderAsTenantPage(<OnboardingView />);

    const sequences = (await screen.findByText('Secuencias')).closest('li')!;
    expect(within(sequences).getByText(/Se habilita cuando la DGII apruebe/)).toBeDefined();
    expect(within(sequences).queryByRole('link')).toBeNull();
    expect(screen.getByText(/Los pasos restantes los hacen otras personas/)).toBeDefined();
    unmount();

    stubApi({ '/api/onboarding': { status: 200, body } });
    const { container } = renderAsTenantPage(<OnboardingBanner />);
    await vi.waitFor(() => expect(container.textContent).toBe(''));
  });

  describe('for a member who only certifies (a partner’s customer)', () => {
    const certifier = ['billing.certificates.manage', 'billing.certification.manage'] as const;

    it('lists only the steps they can act on: no sequences or documents to send them to', async () => {
      stubApi({
        '/api/onboarding': {
          status: 200,
          body: { steps: steps([false, false, false, false]), complete: false, inProduction: true },
        },
      });
      renderAsTenantPage(<OnboardingView />, [...certifier]);

      await screen.findByText('Certificado digital');
      for (const hidden of ['Datos de la empresa', 'Secuencias', 'Primer comprobante']) {
        expect(screen.queryByText(hidden), hidden).toBeNull();
      }
      expect(screen.queryByRole('link', { name: 'Ir a Secuencias' })).toBeNull();
    });

    it('counts only those steps in the home’s banner, and falls silent when none is theirs', async () => {
      stubApi({
        '/api/onboarding': {
          status: 200,
          body: { steps: steps([false, false, false, false]), complete: false, inProduction: true },
        },
      });
      const { unmount } = renderAsTenantPage(<OnboardingBanner />, [...certifier]);
      expect(await screen.findByText(/Falta 1 paso/)).toBeDefined();
      unmount();

      stubApi({
        '/api/onboarding': {
          status: 200,
          body: { steps: steps([false, true, false, false]), complete: false, inProduction: true },
        },
      });
      const { container } = renderAsTenantPage(<OnboardingBanner />, [...certifier]);
      await vi.waitFor(() => expect(container.textContent).toBe(''));
    });

    it('says there is nothing left for them once their steps are done', async () => {
      stubApi({
        '/api/onboarding': {
          status: 200,
          body: { steps: steps([false, true, false, false]), complete: false, inProduction: true },
        },
      });
      renderAsTenantPage(<OnboardingView />, [...certifier]);

      expect(await screen.findByText(/No queda nada para su rol/)).toBeDefined();
    });
  });

  it('shows the platform which steps each organization is missing', async () => {
    const entry = (
      rnc: string,
      done: boolean[],
      certification: PlatformOnboarding['certification'] = { status: 'not_started' },
    ) => ({
      organizationId: `id${rnc}`,
      razonSocial: `Empresa ${rnc}`,
      rnc,
      createdAt: '2026-10-22T10:00:00.000Z',
      steps: steps(done),
      complete: done.every(Boolean),
      inProduction: done.every(Boolean),
      certification,
    });
    stubApi({
      '/api/platform/onboarding': {
        status: 200,
        body: {
          organizations: [
            entry('131000003', [true, false, false, false]),
            entry('131000001', [true, true, true, true]),
          ],
        },
      },
    });
    renderWithProviders(<OnboardingBoard />);

    const behind = (await screen.findByText('Empresa 131000003')).closest('tr')!;
    expect(
      within(behind).getByText('Falta: Certificado digital, Secuencias, Primer comprobante'),
    ).toBeDefined();
    expect(
      within(screen.getByText('Empresa 131000001').closest('tr')!).getByText('Completa'),
    ).toBeDefined();
  });

  it('shows DGII’s certification apart from the certificate file, and links to its progress', async () => {
    const entry = (
      rnc: string,
      done: boolean[],
      certification: PlatformOnboarding['certification'],
    ) => ({
      organizationId: `id${rnc}`,
      razonSocial: `Empresa ${rnc}`,
      rnc,
      createdAt: '2026-10-22T10:00:00.000Z',
      steps: steps(done),
      complete: false,
      inProduction: false,
      certification,
    });
    stubApi({
      '/api/platform/onboarding': {
        status: 200,
        body: {
          organizations: [
            entry('131000001', [true, true, false, false], {
              // The .p12 is valid, yet DGII has not certified the Organization.
              status: 'in_progress',
              phase: 'waiting',
              stage: 'approval_tests',
            }),
            entry('131000002', [true, false, false, false], { status: 'not_started' }),
          ],
        },
      },
    });
    renderWithProviders(<OnboardingBoard />);

    const signed = (await screen.findByText('Empresa 131000001')).closest('tr')!;
    // The column is right after the certificate file's, not at the end.
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Organización',
      'Datos de la empresa',
      'Certificado digital',
      'Certificación DGII',
      'Secuencias',
      'Primer comprobante',
      'Estado',
    ]);
    expect(screen.getByRole('columnheader', { name: 'Certificado digital' })).toBeDefined();
    expect(screen.getByRole('columnheader', { name: 'Certificación DGII' })).toBeDefined();
    expect(screen.getByText(/no indica que la DGII haya autorizado/)).toBeDefined();
    expect(within(signed).getByText('Aprobaciones comerciales')).toBeDefined();
    expect(
      within(signed)
        .getByRole('link', { name: /En curso/ })
        .getAttribute('href'),
    ).toBe('/organizaciones/id131000001/certificacion');
    const idle = screen.getByText('Empresa 131000002').closest('tr')!;
    expect(within(idle).getByText('Sin iniciar')).toBeDefined();
  });
});
