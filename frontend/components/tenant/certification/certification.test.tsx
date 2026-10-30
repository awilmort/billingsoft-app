/** @vitest-environment jsdom */
import {
  CERTIFICATION_STAGES,
  SIMULATION_REQUIREMENTS,
  type CertificationState,
  type SetProgress,
  type SimulationProgress,
} from '@billingsoft/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestsMade, sentBody, stubApi } from '@/test/api-stub';
import { renderAsTenantPage, renderWithProviders } from '@/test/render';
import { CertificationView } from './certification-view';
import { SetPanel } from './set-panel';
import { SimulationGenerator } from './simulation-generator';

afterEach(() => {
  vi.unstubAllGlobals();
});

const click = (element: HTMLElement) => fireEvent.click(element);

/** Chooses `file` in the file field labelled `label`. */
function chooseFile(label: RegExp, file: File) {
  fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
}

type Requirement = SimulationProgress['requirements'][number];

/** The simulation in `phase`, every kind as `requirement` says (nothing accepted by default). */
function simulationAt(
  phase: SimulationProgress['phase'],
  requirement: (id: Requirement['id'], required: number) => Partial<Requirement> = () => ({}),
): SimulationProgress {
  return {
    phase,
    requirements: SIMULATION_REQUIREMENTS.map(({ id, required }) => ({
      id,
      required,
      accepted: 0,
      status: 'pending',
      messages: [],
      ...requirement(id, required),
    })),
  };
}

/** The state of an Organization that started: its first stage current, nothing done. */
function stateFor(overrides: Partial<CertificationState> = {}): CertificationState {
  return {
    started: true,
    environment: 'certecf',
    mode: 'guided',
    hasPortalPassword: false,
    certificateReady: true,
    stages: CERTIFICATION_STAGES.map((stage, index) => ({
      stage,
      status: index === 0 ? 'current' : 'upcoming',
      markedComplete: false,
      confirmations: [],
    })),
    simulation: simulationAt('ready'),
    forms: {
      softwareName: 'BillingSoft',
      softwareVersion: '1',
      receptionUrl: 'https://api.billingsoft.net/fe/recepcion/api/ecf',
      approvalUrl: 'https://api.billingsoft.net/fe/aprobacioncomercial/api/ecf',
      providerRnc: '131918794',
    },
    ...overrides,
  };
}

/** `state` with `current` as the stage in progress and every one before it done. */
function atStage(
  current: (typeof CERTIFICATION_STAGES)[number],
  extra: Partial<CertificationState> = {},
) {
  const index = CERTIFICATION_STAGES.indexOf(current);
  return stateFor({
    stages: CERTIFICATION_STAGES.map((stage, i) => ({
      stage,
      status: i < index ? 'done' : i === index ? 'current' : 'upcoming',
      markedComplete: false,
      confirmations: [],
    })),
    ...extra,
  });
}

const progress = (
  phase: SetProgress['phase'],
  documents: SetProgress['documents'],
): SetProgress => ({
  phase,
  documents,
});

const doc = (
  key: string,
  status: SetProgress['documents'][number]['status'],
  overrides: Partial<SetProgress['documents'][number]> = {},
): SetProgress['documents'][number] => ({
  key,
  kind: 'ecf',
  type: '31',
  status,
  messages: [],
  ...overrides,
});

describe('before the Organization starts', () => {
  it('explains the process and what starting changes, and starts it', async () => {
    const fetchMock = stubApi({
      '/api/certification': {
        status: 200,
        body: stateFor({ started: false, environment: 'testecf' }),
      },
      'POST /api/certification/start': { status: 200, body: stateFor() },
    });
    renderAsTenantPage(<CertificationView />);

    expect(
      await screen.findByText(
        /ambiente de certificación de la DGII, donde no tienen efecto fiscal/,
      ),
    ).toBeDefined();
    click(screen.getByRole('button', { name: 'Usar el asistente paso a paso' }));

    expect(
      await screen.findByRole('navigation', { name: 'Etapas de la certificación' }),
    ).toBeDefined();
    expect(requestsMade(fetchMock)).toContain('POST /api/certification/start');
    expect(sentBody(fetchMock, 1)).toEqual({ mode: 'guided' });
  });

  it('offers the two ways as cards, and starts the automated one when it is chosen', async () => {
    const fetchMock = stubApi({
      '/api/certification': {
        status: 200,
        body: stateFor({ started: false, environment: 'testecf' }),
      },
      'POST /api/certification/start': {
        status: 200,
        body: stateFor({ mode: 'automated' }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(await screen.findByRole('heading', { name: 'Asistente paso a paso' })).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Certificación automática' })).toBeDefined();
    click(screen.getByRole('button', { name: 'Usar la certificación automática' }));

    expect(
      await screen.findByRole('heading', { name: /pida a la DGII ser emisor electrónico/ }),
    ).toBeDefined();
    expect(sentBody(fetchMock, 1)).toEqual({ mode: 'automated' });
  });

  it('does not let either way start without a certificate', async () => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: stateFor({ started: false, certificateReady: false }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    await screen.findByRole('heading', { name: 'Asistente paso a paso' });
    for (const name of ['Usar el asistente paso a paso', 'Usar la certificación automática']) {
      expect(screen.getByRole('button', { name }).hasAttribute('disabled')).toBe(true);
    }
  });

  it('says a valid certificate is needed, and where to upload it', async () => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: stateFor({ started: false, certificateReady: false }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('link', { name: 'Subir el certificado' }).getAttribute('href'),
    ).toBe('/certificado');
  });
});

describe('the stages', () => {
  it('shows the progress, marks the current stage and its steps', async () => {
    stubApi({ '/api/certification': { status: 200, body: atStage('data_tests') } });
    renderAsTenantPage(<CertificationView />);

    expect(await screen.findByText('2 de 8 etapas completadas')).toBeDefined();
    const nav = screen.getByRole('navigation', { name: 'Etapas de la certificación' });
    const current = within(nav).getByRole('button', { current: 'step' });
    expect(current.textContent).toContain('Pruebas de datos');
    expect(screen.getByRole('heading', { level: 2, name: 'Pruebas de datos' })).toBeDefined();
    expect(screen.getByText('Descargue el set de datos')).toBeDefined();
  });

  it('lets the Organization read another stage, saying it comes later', async () => {
    stubApi({ '/api/certification': { status: 200, body: stateFor() } });
    renderAsTenantPage(<CertificationView />);
    const nav = await screen.findByRole('navigation', { name: 'Etapas de la certificación' });

    click(within(nav).getByRole('button', { name: /Simulación/ }));

    expect(screen.getByRole('heading', { level: 2, name: 'Simulación' })).toBeDefined();
    expect(screen.getByRole('note').textContent).toContain('Esta etapa viene después');
  });

  it('confirms a step done in DGII’s portal, and shows it confirmed', async () => {
    const confirmed = atStage('application');
    confirmed.stages[0]!.confirmations = [{ key: 'ofv_ready', done: true }];
    const fetchMock = stubApi({
      '/api/certification': { status: 200, body: stateFor() },
      'PUT /api/certification/confirmations/ofv_ready': { status: 200, body: confirmed },
    });
    renderAsTenantPage(<CertificationView />);

    click(await screen.findByRole('button', { name: 'Todo está en orden en mi OFV' }));

    // The way on moves to the next stage; the confirmed one stays open to read, and to undo.
    expect(await screen.findByRole('heading', { level: 2, name: 'Solicitud' })).toBeDefined();
    expect(sentBody(fetchMock, 1)).toEqual({ done: true });
    click(screen.getByRole('button', { name: /Antes de empezar/ }));
    expect(screen.getByRole('button', { name: 'Deshacer' })).toBeDefined();
  });

  it('gives the values to type into DGII’s application form, domain only', async () => {
    stubApi({ '/api/certification': { status: 200, body: atStage('application') } });
    renderAsTenantPage(<CertificationView />);

    await screen.findByText('Complete el formulario de postulación');

    for (const value of ['BillingSoft', '1', 'api.billingsoft.net', '131918794']) {
      expect(screen.getAllByText(value).length).toBeGreaterThan(0);
    }
    expect(screen.queryByText('https://api.billingsoft.net/fe/recepcion/api/ecf')).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Copiar / }).length).toBeGreaterThanOrEqual(5);
  });

  it('signs the application file DGII generated, and says it was signed', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:signed');
    URL.revokeObjectURL = vi.fn();
    const fetchMock = stubApi({
      '/api/certification': { status: 200, body: atStage('application') },
      'POST /api/certification/sign/application': {
        status: 200,
        body: {
          fileName: 'postulacion-firmada.xml',
          xml: '<Postulacion><Signature/></Postulacion>',
        },
      },
    });
    renderAsTenantPage(<CertificationView />);

    await screen.findByLabelText(/Archivo de la postulación/);
    chooseFile(
      /Archivo de la postulación/,
      new File(['<Postulacion/>'], 'postulacion.xml', { type: 'text/xml' }),
    );
    click(screen.getByRole('button', { name: 'Firmar archivo' }));

    expect(await screen.findByText(/Archivo firmado: postulacion-firmada\.xml/)).toBeDefined();
    expect(sentBody(fetchMock, 1)).toEqual({ xml: '<Postulacion/>' });
    expect(URL.createObjectURL).toHaveBeenCalled();
  });

  it('shows what the API refused a file for', async () => {
    stubApi({
      '/api/certification': { status: 200, body: atStage('application') },
      'POST /api/certification/sign/application': {
        status: 400,
        body: { error: { code: 'VALIDATION_ERROR', message: 'El archivo ya está firmado.' } },
      },
    });
    renderAsTenantPage(<CertificationView />);

    await screen.findByLabelText(/Archivo de la postulación/);
    chooseFile(/Archivo de la postulación/, new File(['<Postulacion/>'], 'postulacion.xml'));
    click(screen.getByRole('button', { name: 'Firmar archivo' }));

    expect((await screen.findByRole('alert')).textContent).toBe('El archivo ya está firmado.');
  });

  it('shows what DGII accepted of the simulation, and generates the rest with one button', async () => {
    const simulation = simulationAt('ready', (id) => (id === '31' ? { accepted: 3 } : {}));
    stubApi({ '/api/certification': { status: 200, body: atStage('simulation', { simulation }) } });
    renderAsTenantPage(<CertificationView />);

    const row = (await screen.findByText('Factura de crédito fiscal (31)')).closest('li')!;
    expect(within(row).getByText('3 de 4')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeDefined();
    expect(screen.queryByRole('link', { name: /Emitir/ })).toBeNull();
  });

  it('offers the printed representation of each kind DGII accepted', async () => {
    const simulation = simulationAt('complete', (id, required) => ({
      accepted: required,
      status: 'complete',
      documentId: id === '31' ? '66aaaaaaaaaaaaaaaaaaaaaa' : undefined,
    }));
    stubApi({ '/api/certification': { status: 200, body: atStage('printed', { simulation }) } });
    renderAsTenantPage(<CertificationView />);

    const row = (await screen.findByText('Factura de crédito fiscal (31)')).closest('li')!;
    expect(within(row).getByRole('link', { name: 'Abrir PDF' }).getAttribute('href')).toBe(
      '/api/documents/66aaaaaaaaaaaaaaaaaaaaaa/pdf',
    );
    const missing = screen.getByText('Nota de débito (33)').closest('li')!;
    expect(within(missing).getByText(/Aún no hay un comprobante aceptado/)).toBeDefined();
  });

  it('offers the consumer invoices of the data set to download', async () => {
    const dataSet = progress('complete', [
      doc('E310000000001', 'accepted'),
      doc('E320000000011', 'ready', { kind: 'consumer', type: '32' }),
    ]);
    stubApi({ '/api/certification': { status: 200, body: atStage('data_tests', { dataSet }) } });
    renderAsTenantPage(<CertificationView />);

    const link = await screen.findByRole('link', { name: 'Descargar' });
    expect(link.getAttribute('href')).toBe(
      '/api/certification/sets/data/documents/consumer/E320000000011/xml',
    );
  });
});

describe('a stage the Organization already completed', () => {
  it('can be marked as completed, which moves the wizard on', async () => {
    const marked = atStage('approval_tests');
    marked.stages[2] = { ...marked.stages[2]!, markedComplete: true };
    const fetchMock = stubApi({
      '/api/certification': { status: 200, body: atStage('data_tests') },
      'PUT /api/certification/stages/data_tests': { status: 200, body: marked },
    });
    renderAsTenantPage(<CertificationView />);

    click(await screen.findByRole('button', { name: 'Marcar etapa como completada' }));

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Aprobaciones comerciales' }),
    ).toBeDefined();
    expect(sentBody(fetchMock, 1)).toEqual({ done: true });
  });

  it('can be taken back', async () => {
    const marked = atStage('approval_tests');
    marked.stages[2] = { ...marked.stages[2]!, markedComplete: true };
    const fetchMock = stubApi({
      '/api/certification': { status: 200, body: marked },
      'PUT /api/certification/stages/data_tests': { status: 200, body: atStage('data_tests') },
    });
    renderAsTenantPage(<CertificationView />);
    click(await screen.findByRole('button', { name: /Pruebas de datos/ }));

    expect(screen.getByText(/Usted marcó esta etapa como completada/)).toBeDefined();
    click(screen.getByRole('button', { name: 'Deshacer' }));

    await waitFor(() =>
      expect(requestsMade(fetchMock)).toContain('PUT /api/certification/stages/data_tests'),
    );
    expect(sentBody(fetchMock, 1)).toEqual({ done: false });
  });

  it('is not offered for a stage that is done by itself', async () => {
    stubApi({ '/api/certification': { status: 200, body: atStage('data_tests') } });
    renderAsTenantPage(<CertificationView />);
    const nav = await screen.findByRole('navigation', { name: 'Etapas de la certificación' });

    click(within(nav).getByRole('button', { name: /Antes de empezar/ }));

    expect(screen.queryByRole('button', { name: 'Marcar etapa como completada' })).toBeNull();
  });
});

describe('a test set', () => {
  it('is uploaded as the Excel file DGII gave, in base64', async () => {
    const prepared = progress('ready', [doc('E310000000001', 'ready')]);
    const fetchMock = stubApi({
      '/api/certification': { status: 200, body: atStage('data_tests') },
      'POST /api/certification/sets/data': { status: 201, body: prepared },
    });
    renderAsTenantPage(<CertificationView />);

    await screen.findByLabelText(/Archivo Excel de la DGII/);
    chooseFile(/Archivo Excel de la DGII/, new File(['hola'], 'set.xlsx'));
    click(screen.getByRole('button', { name: 'Preparar documentos' }));

    await waitFor(() =>
      expect(requestsMade(fetchMock)).toContain('POST /api/certification/sets/data'),
    );
    expect(sentBody(fetchMock, 1)).toEqual({ xlsx: btoa('hola') });
  });

  it('shows why a set was refused', async () => {
    stubApi({
      '/api/certification': { status: 200, body: atStage('data_tests') },
      'POST /api/certification/sets/data': {
        status: 400,
        body: {
          error: { code: 'VALIDATION_ERROR', message: 'ECF: Column X has no place in the schema.' },
        },
      },
    });
    renderAsTenantPage(<CertificationView />);

    await screen.findByLabelText(/Archivo Excel de la DGII/);
    chooseFile(/Archivo Excel de la DGII/, new File(['x'], 'set.xlsx'));
    click(screen.getByRole('button', { name: 'Preparar documentos' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Column X has no place');
  });
});

describe('SetPanel', () => {
  const ready = progress('ready', [
    doc('E310000000001', 'ready'),
    doc('E320000000011', 'ready', { kind: 'rfce', type: '32' }),
  ]);

  it('sends step by step until DGII has accepted everything', async () => {
    const steps = [
      progress('sending', [doc('E310000000001', 'in_process'), ready.documents[1]!]),
      progress('sending', [doc('E310000000001', 'accepted'), ready.documents[1]!]),
      progress('complete', [
        doc('E310000000001', 'accepted'),
        doc('E320000000011', 'accepted', { kind: 'rfce', type: '32' }),
      ]),
    ];
    let call = 0;
    const fetchMock = stubApi({
      'POST /api/certification/sets/data/advance': () => ({ status: 200, body: steps[call++] }),
    });
    renderWithProviders(<SetPanel set="data" progress={ready} pollIntervalMs={0} />);

    click(screen.getByRole('button', { name: 'Enviar a la DGII' }));

    await waitFor(() => expect(requestsMade(fetchMock)).toHaveLength(3));
    expect(new Set(requestsMade(fetchMock))).toEqual(
      new Set(['POST /api/certification/sets/data/advance']),
    );
  });

  it('shows each document’s status and DGII’s reasons, and what to do after a rejection', () => {
    renderWithProviders(
      <SetPanel
        set="data"
        progress={progress('blocked', [
          doc('E310000000001', 'accepted'),
          doc('E410000000001', 'rejected', {
            type: '41',
            messages: ['102 RNC comprador no existe'],
          }),
        ])}
      />,
    );

    expect(screen.getByRole('status').textContent).toContain('La DGII rechazó un documento');
    expect(screen.getByText('102 RNC comprador no existe')).toBeDefined();
    expect(screen.getByText('Rechazado')).toBeDefined();
    expect(screen.getByRole('alert').textContent).toContain('empezar de nuevo con un set nuevo');
    expect(screen.queryByRole('button', { name: 'Enviar a la DGII' })).toBeNull();
    // A new set can be uploaded.
    expect(screen.getByLabelText(/Usar otro archivo Excel/)).toBeDefined();
  });

  it('shows the error when DGII cannot be reached, and lets the Organization try again', async () => {
    stubApi({
      'POST /api/certification/sets/data/advance': {
        status: 502,
        body: {
          error: {
            code: 'DGII_ERROR',
            message: 'No se pudo conectar con la DGII. Intente de nuevo.',
          },
        },
      },
    });
    renderWithProviders(<SetPanel set="data" progress={ready} pollIntervalMs={0} />);

    click(screen.getByRole('button', { name: 'Enviar a la DGII' }));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'No se pudo conectar con la DGII',
    );
    expect(
      screen.getByRole('button', { name: /Enviar a la DGII|Continuar el envío/ }),
    ).toBeDefined();
  });

  it('can be paused while sending', async () => {
    let calls = 0;
    stubApi({
      'POST /api/certification/sets/data/advance': () => {
        calls += 1;
        return {
          status: 200,
          body: progress('sending', [doc('E310000000001', 'in_process'), ready.documents[1]!]),
        };
      },
    });
    renderWithProviders(<SetPanel set="data" progress={ready} pollIntervalMs={5} />);

    click(screen.getByRole('button', { name: 'Enviar a la DGII' }));
    click(await screen.findByRole('button', { name: 'Pausar' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Pausar' })).toBeNull());
    const settled = calls;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toBe(settled);
    // Sending can be started again, from where it stopped.
    expect(screen.getByRole('button', { name: 'Enviar a la DGII' })).toBeDefined();
  });
});

describe('SimulationGenerator', () => {
  const ADVANCE = 'POST /api/certification/simulation/advance';

  it('generates step by step, retrying the rejected kinds on the first call only, until DGII accepted everything', async () => {
    const steps = [
      simulationAt('ready', (id) => (id === '31' ? { status: 'in_process' } : {})),
      simulationAt('waiting', () => ({ status: 'in_process' })),
      simulationAt('complete', (_, required) => ({ accepted: required, status: 'complete' })),
    ];
    let call = 0;
    const fetchMock = stubApi({ [ADVANCE]: () => ({ status: 200, body: steps[call++] }) });
    renderWithProviders(
      <SimulationGenerator progress={simulationAt('ready')} pollIntervalMs={0} />,
    );

    click(screen.getByRole('button', { name: 'Generar y enviar los comprobantes' }));

    await waitFor(() => expect(requestsMade(fetchMock)).toHaveLength(3));
    expect([0, 1, 2].map((index) => sentBody(fetchMock, index))).toEqual([
      { retry: true },
      { retry: false },
      { retry: false },
    ]);
  });

  it('shows each kind as DGII has it: validating, with a spinner, and rejected, with DGII’s reasons', () => {
    renderWithProviders(
      <SimulationGenerator
        progress={simulationAt('waiting', (id) =>
          id === '31'
            ? { status: 'in_process', accepted: 1 }
            : id === '45'
              ? { status: 'rejected', messages: ['102 RNC comprador no existe'] }
              : {},
        )}
      />,
    );

    const validating = screen.getByText('Factura de crédito fiscal (31)').closest('li')!;
    expect(
      within(validating).getByText('En proceso').querySelector('.animate-spin'),
    ).not.toBeNull();
    expect(within(validating).getByText('1 de 4')).toBeDefined();
    const rejected = screen.getByText('Gubernamental (45)').closest('li')!;
    expect(within(rejected).getByText('Rechazado')).toBeDefined();
    expect(within(rejected).getByText('102 RNC comprador no existe')).toBeDefined();
    expect(
      screen.getByRole('progressbar', { name: '1 de 25 comprobantes aceptados' }),
    ).toBeDefined();
  });

  it('offers to retry when DGII’s rejections stopped it, and shows why a step failed', async () => {
    stubApi({
      [ADVANCE]: {
        status: 409,
        body: {
          error: {
            code: 'CONFLICT',
            message: 'La simulación se genera con los datos del set de la DGII.',
          },
        },
      },
    });
    renderWithProviders(
      <SimulationGenerator
        progress={simulationAt('blocked', (id) =>
          id === '45' ? { status: 'rejected', messages: ['102 RNC comprador no existe'] } : {},
        )}
        pollIntervalMs={0}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('motivos de la DGII');

    click(screen.getByRole('button', { name: 'Reintentar los rechazados' }));

    await waitFor(() => expect(screen.getByText(/se genera con los datos del set/)).toBeDefined());
    expect(screen.getByRole('button', { name: 'Reintentar los rechazados' })).toBeDefined();
  });
});

describe('switching the way of completing the certification', () => {
  it('lets a guided certification move to the automated one', async () => {
    const fetchMock = stubApi({
      '/api/certification': { status: 200, body: stateFor() },
      'PUT /api/certification/mode': { status: 200, body: stateFor({ mode: 'automated' }) },
    });
    renderAsTenantPage(<CertificationView />);

    click(await screen.findByRole('button', { name: 'Cambiar a certificación automática' }));

    expect(
      await screen.findByRole('heading', { name: /pida a la DGII ser emisor electrónico/ }),
    ).toBeDefined();
    expect(sentBody(fetchMock, 1)).toEqual({ mode: 'automated' });
  });

  it('lets an automated certification return to the wizard', async () => {
    stubApi({
      '/api/certification': { status: 200, body: stateFor({ mode: 'automated' }) },
      'PUT /api/certification/mode': { status: 200, body: stateFor({ mode: 'guided' }) },
    });
    renderAsTenantPage(<CertificationView />);

    click(await screen.findByRole('button', { name: 'Cambiar al asistente paso a paso' }));

    expect(
      await screen.findByRole('navigation', { name: 'Etapas de la certificación' }),
    ).toBeDefined();
  });
});

describe('the automated certification', () => {
  const automated = (overrides: Partial<CertificationState> = {}) =>
    stateFor({ mode: 'automated', ...overrides });

  it('guides the request in the Oficina Virtual with its screenshots, before the password', async () => {
    stubApi({ '/api/certification': { status: 200, body: automated() } });
    renderAsTenantPage(<CertificationView />);

    expect(await screen.findByRole('heading', { name: /pida a la DGII/ })).toBeDefined();
    expect(screen.getAllByRole('img').map((image) => image.getAttribute('src'))).toEqual([
      '/certification/ofv/1-menu.png',
      '/certification/ofv/2-intro.png',
      '/certification/ofv/3-representative.png',
      '/certification/ofv/4a-summary.png',
      '/certification/ofv/4b-submit.png',
      '/certification/ofv/5a-inbox.png',
      '/certification/ofv/5b-message.png',
    ]);
    expect(screen.getByText(/CREACION DE USUARIO CERTIFICACION/, { selector: 'p' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Iniciar' })).toBeNull();
  });

  it('keeps the portal password it is given, and then offers to start', async () => {
    const fetchMock = stubApi({
      '/api/certification': { status: 200, body: automated() },
      'PUT /api/certification/automation/password': {
        status: 200,
        body: automated({ hasPortalPassword: true }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    fireEvent.change(await screen.findByLabelText(/^Contraseña/), {
      target: { value: 'Portal-Clave-1' },
    });
    click(screen.getByRole('button', { name: 'Guardar y continuar' }));

    expect(await screen.findByRole('button', { name: 'Iniciar' })).toBeDefined();
    expect(sentBody(fetchMock, 1)).toEqual({ password: 'Portal-Clave-1' });
  });

  it('says a certificate is needed when there is none', async () => {
    stubApi({
      '/api/certification': { status: 200, body: automated({ certificateReady: false }) },
    });
    renderAsTenantPage(<CertificationView />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('link', { name: 'Subir el certificado' })).toBeDefined();
  });

  it('runs until DGII’s turn or an obstacle, showing the step and what was done', async () => {
    const answers = [
      {
        phase: 'working',
        portalStep: 1,
        message: 'La postulación fue firmada y enviada a la DGII.',
      },
      {
        phase: 'blocked',
        portalStep: 2,
        message: 'BillingSoft todavía no automatiza el paso 2 del portal.',
      },
    ];
    const fetchMock = stubApi({
      '/api/certification': { status: 200, body: automated({ hasPortalPassword: true }) },
      'POST /api/certification/automation/advance': () => ({
        status: 200,
        body: answers.shift(),
      }),
    });
    renderAsTenantPage(<CertificationView />);

    click(await screen.findByRole('button', { name: 'Iniciar' }));

    expect(await screen.findByText('Se necesita su atención.')).toBeDefined();
    expect(screen.getByText('Paso del portal de la DGII: 2 de 15')).toBeDefined();
    expect(screen.getByText(/todavía no automatiza el paso 2/)).toBeDefined();
    expect(
      requestsMade(fetchMock).filter((request) => request.endsWith('/automation/advance')),
    ).toHaveLength(2);
    expect(await screen.findByRole('button', { name: 'Continuar' })).toBeDefined();
  });

  it('asks for the password again when the portal refused it', async () => {
    stubApi({
      '/api/certification': { status: 200, body: automated({ hasPortalPassword: true }) },
      'POST /api/certification/automation/advance': {
        status: 200,
        body: { phase: 'needs_password', message: 'La DGII no aceptó el RNC o la contraseña.' },
      },
    });
    renderAsTenantPage(<CertificationView />);

    click(await screen.findByRole('button', { name: 'Iniciar' }));

    expect(await screen.findByText('Se necesita la contraseña del portal.')).toBeDefined();
    expect(screen.getByText('La DGII no aceptó el RNC o la contraseña.')).toBeDefined();
  });
});
