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
    automation: { phase: 'needs_password' },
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

  it('gives the values to type into DGII’s application form: own software, domain only', async () => {
    stubApi({ '/api/certification': { status: 200, body: atStage('application') } });
    renderAsTenantPage(<CertificationView />);

    await screen.findByText('Complete el formulario de postulación');

    for (const value of ['PROPIO', 'BillingSoft', '1', 'api.billingsoft.net']) {
      expect(screen.getAllByText(value).length).toBeGreaterThan(0);
    }
    expect(screen.queryByText(/proveedor/i)).toBeNull();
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
      '/api/certification/documents/66aaaaaaaaaaaaaaaaaaaaaa/pdf',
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
  const automated = (
    automation: CertificationState['automation'] = { phase: 'idle' },
    overrides: Partial<CertificationState> = {},
  ) =>
    stateFor({
      mode: 'automated',
      hasPortalPassword: automation.phase !== 'needs_password',
      automation,
      ...overrides,
    });
  const stageStatuses = () =>
    within(screen.getByRole('navigation', { name: 'Etapas de la certificación' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);

  it('says what it does, not what the wizard does', async () => {
    stubApi({ '/api/certification': { status: 200, body: automated() } });
    renderAsTenantPage(<CertificationView />);

    expect(await screen.findByText(/BillingSoft completa por usted el proceso/)).toBeDefined();
    expect(screen.queryByText(/Le guiamos paso a paso/)).toBeNull();
  });

  it('guides the request in the Oficina Virtual with its screenshots, before the password', async () => {
    stubApi({
      '/api/certification': { status: 200, body: automated({ phase: 'needs_password' }) },
    });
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
      '/api/certification': { status: 200, body: automated({ phase: 'needs_password' }) },
      'PUT /api/certification/automation/password': { status: 200, body: automated() },
    });
    renderAsTenantPage(<CertificationView />);

    fireEvent.change(await screen.findByLabelText(/^Contraseña/, { selector: 'input' }), {
      target: { value: 'Portal-Clave-1' },
    });
    click(screen.getByRole('button', { name: 'Guardar y continuar' }));

    expect(await screen.findByRole('button', { name: 'Iniciar' })).toBeDefined();
    expect(sentBody(fetchMock, 1)).toEqual({ password: 'Portal-Clave-1' });
  });

  it('asks for the password again, saying why, when DGII refused it', async () => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated({ phase: 'needs_password', activity: 'password_rejected' }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect((await screen.findByRole('alert')).textContent).toContain(
      'La DGII no aceptó la contraseña del portal',
    );
    expect(screen.getByRole('button', { name: 'Guardar y continuar' })).toBeDefined();
  });

  it('starts the work in the background, and says at once what it is doing', async () => {
    const fetchMock = stubApi({
      '/api/certification': { status: 200, body: automated() },
      'POST /api/certification/automation/start': {
        status: 200,
        body: automated({ phase: 'running', activity: 'starting' }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    click(await screen.findByRole('button', { name: 'Iniciar' }));

    expect(await screen.findAllByText('Preparando la certificación automática…')).not.toHaveLength(
      0,
    );
    expect(requestsMade(fetchMock)).toContain('POST /api/certification/automation/start');
    expect(screen.getByRole('button', { name: 'Pausar' })).toBeDefined();
  });

  it('shows the work as it goes, asking again while BillingSoft works', async () => {
    const answers = [
      automated({ phase: 'running', activity: 'generating_application', portalStep: 1 }),
      automated({ phase: 'running', activity: 'uploading_application', portalStep: 1 }),
    ];
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      stubApi({ '/api/certification': () => ({ status: 200, body: answers.shift() ?? answers }) });
      renderAsTenantPage(<CertificationView />);

      expect(
        await screen.findAllByText(
          'Generando el formulario de postulación con los datos de su empresa…',
        ),
      ).not.toHaveLength(0);
      await vi.advanceTimersByTimeAsync(2_500);
      expect(
        await screen.findAllByText('Enviando la postulación firmada a la DGII…'),
      ).not.toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the stages as far as DGII’s portal is, with the current one’s activity', async () => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated({ phase: 'running', activity: 'uploading_application', portalStep: 4 }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    await screen.findByRole('navigation', { name: 'Etapas de la certificación' });
    const items = stageStatuses();
    expect(items.slice(0, 4).every((item) => item.includes('Completada'))).toBe(true);
    expect(items[4]).toContain('Simulación');
    expect(items[4]).toContain('Enviando la postulación firmada a la DGII…');
    expect(items[4]).toContain('En curso');
    expect(items.slice(5).every((item) => item.includes('Pendiente'))).toBe(true);
    expect(screen.getByText('4 de 8 etapas completadas')).toBeDefined();
    expect(screen.queryByText(/del portal de la DGII/)).toBeNull();
  });

  it('shows DGII’s words and what to do about it when it stopped, and retries after the fix', async () => {
    const fetchMock = stubApi({
      '/api/certification': {
        status: 200,
        body: automated({
          phase: 'blocked',
          activity: 'application_rejected',
          portalStep: 1,
          message: 'Error: el representante no corresponde al registrado',
          hint: 'representative',
        }),
      },
      'POST /api/certification/automation/start': {
        status: 200,
        body: automated({ phase: 'running', activity: 'starting', portalStep: 1 }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    const status = await screen.findByText(
      /La DGII indicó: Error: el representante no corresponde/,
    );
    expect(status).toBeDefined();
    expect(
      screen.getByText(/Actualice los datos de su representante en la Oficina Virtual/),
    ).toBeDefined();
    click(screen.getByRole('button', { name: 'Reintentar' }));

    expect(await screen.findByRole('button', { name: 'Pausar' })).toBeDefined();
    expect(requestsMade(fetchMock)).toContain('POST /api/certification/automation/start');
  });

  it('says it is fixing what it can fix, without showing DGII’s error', async () => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated({
          phase: 'running',
          activity: 'retrying_application',
          portalStep: 1,
        }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(
      await screen.findAllByText(/BillingSoft lo está generando y enviando de nuevo/),
    ).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('says it is processing, not that it waits, while DGII reviews what was sent', async () => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated({ phase: 'waiting', activity: 'awaiting_review', portalStep: 1 }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(
      await screen.findByText('En proceso. Verificando los resultados ante la DGII...', {
        selector: 'p',
      }),
    ).toBeDefined();
    expect(screen.queryByText(/Próxima consulta/)).toBeNull();
    expect(screen.queryByText(/Esperando/)).toBeNull();
  });

  it('pauses the work', async () => {
    const fetchMock = stubApi({
      '/api/certification': {
        status: 200,
        body: automated({ phase: 'waiting', activity: 'awaiting_review', portalStep: 1 }),
      },
      'POST /api/certification/automation/pause': {
        status: 200,
        body: automated({ phase: 'idle', activity: 'awaiting_review', portalStep: 1 }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    click(await screen.findByRole('button', { name: 'Pausar' }));

    expect(await screen.findByRole('button', { name: 'Continuar' })).toBeDefined();
    expect(screen.getAllByText('La certificación automática está en pausa.')).not.toHaveLength(0);
    expect(requestsMade(fetchMock)).toContain('POST /api/certification/automation/pause');
  });

  it('says how many of the tests DGII has accepted while it sends them', async () => {
    const document = (key: string, status: 'accepted' | 'in_process' | 'ready') => ({
      key,
      kind: 'ecf' as const,
      type: '31',
      status,
      messages: [],
    });
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated(
          { phase: 'running', activity: 'sending_test_set', portalStep: 2 },
          {
            dataSet: {
              phase: 'sending',
              documents: [
                document('E310000000001', 'accepted'),
                document('E310000000002', 'in_process'),
                document('E310000000003', 'ready'),
                { ...document('E320000000004', 'ready'), kind: 'consumer' as const },
              ],
            },
          },
        ),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(
      await screen.findAllByText(
        'Enviando los comprobantes de prueba a la DGII (1 de 3 aceptados)…',
      ),
    ).not.toHaveLength(0);
    expect(screen.queryByText(/del portal de la DGII/)).toBeNull();
  });

  it('shows the tests by kind of document, with how many DGII accepted of each', async () => {
    const document = (
      key: string,
      type: string,
      status: 'accepted' | 'in_process' | 'ready' | 'rejected',
      kind: 'ecf' | 'rfce' | 'consumer' = 'ecf',
      messages: string[] = [],
    ) => ({ key, kind, type, status, messages });
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated(
          { phase: 'running', activity: 'sending_test_set', portalStep: 2 },
          {
            dataSet: {
              phase: 'sending',
              documents: [
                document('E310000000001', '31', 'accepted'),
                document('E310000000002', '31', 'in_process'),
                document('E410000000001', '41', 'rejected', 'ecf', ['102 RNC no existe']),
                document('E320000000011', '32', 'ready', 'rfce'),
                document('E320000000012', '32', 'ready', 'consumer'),
              ],
            },
          },
        ),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(await screen.findByText('1 de 4 comprobantes aceptados por la DGII')).toBeDefined();
    const rows = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(rows.find((row) => row?.includes('Factura de crédito fiscal (31)'))).toContain(
      '1 de 2En proceso',
    );
    expect(rows.find((row) => row?.includes('Compras (41)'))).toContain('0 de 1Rechazado');
    expect(rows.find((row) => row?.includes('Compras (41)'))).toContain(
      'E410000000001: 102 RNC no existe',
    );
    expect(rows.find((row) => row?.includes('menor de RD$250,000 (32)'))).toContain(
      '0 de 1Pendiente',
    );
    // The small consumer invoice is uploaded, not sent to DGII's services: it is not a row.
    expect(rows.filter((row) => row?.includes('(32)'))).toHaveLength(1);
  });

  it('shows the simulation kind by kind while BillingSoft issues it', async () => {
    const simulation = simulationAt('ready', (id) =>
      id === '31'
        ? { accepted: 4, status: 'complete' }
        : id === '33'
          ? { status: 'in_process' }
          : {},
    );
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated(
          { phase: 'running', activity: 'sending_test_set', portalStep: 4 },
          { simulation },
        ),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(await screen.findByText('4 de 25 comprobantes aceptados por la DGII')).toBeDefined();
    const rows = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(rows.find((row) => row?.includes('Factura de crédito fiscal (31)'))).toContain(
      '4 de 4Completo',
    );
    expect(rows.find((row) => row?.includes('Nota de débito (33)'))).toContain('0 de 1En proceso');
    expect(rows.find((row) => row?.includes('Pagos al exterior (47)'))).toContain(
      '0 de 2Pendiente',
    );
    expect(screen.getAllByRole('progressbar').length).toBeGreaterThan(11);
  });

  it('counts what DGII accepted of the simulation while it sends it', async () => {
    const simulation = simulationAt('ready', (id) =>
      id === '31' ? { accepted: 4 } : id === '32_large' ? { accepted: 1 } : {},
    );
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated(
          { phase: 'running', activity: 'sending_test_set', portalStep: 4 },
          { simulation },
        ),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(
      await screen.findAllByText(
        'Enviando los comprobantes de prueba a la DGII (5 de 25 aceptados)…',
      ),
    ).not.toHaveLength(0);
  });

  it.each([
    [
      'preparing_test_set',
      'Descargando el set de pruebas de la DGII y firmando los comprobantes con su certificado…',
    ],
    ['uploading_consumer_invoices', 'Subiendo al portal las facturas de consumo firmadas…'],
    [
      'generating_printed',
      'Generando las representaciones impresas (PDF) de los comprobantes de la simulación…',
    ],
    ['uploading_printed', 'Enviando las representaciones impresas a la DGII…'],
    ['generating_declaration', 'Generando el archivo de la declaración jurada…'],
    ['signing_declaration', 'Firmando la declaración jurada con su certificado digital…'],
    ['uploading_declaration', 'Enviando la declaración jurada firmada a la DGII…'],
    [
      'confirming_urls',
      'Confirmando en el portal las URLs de sus servicios de recepción y aprobación comercial…',
    ],
    [
      'starting_reception_test',
      'Pidiendo a la DGII que envíe sus comprobantes de prueba a BillingSoft…',
    ],
  ] as const)('says what it does when it is %s', async (activity, text) => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated({ phase: 'running', activity, portalStep: 2 }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(await screen.findAllByText(text)).not.toHaveLength(0);
  });

  it('shows DGII’s words when it did not accept the tests, and retries after the fix', async () => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated({
          phase: 'blocked',
          activity: 'test_set_rejected',
          portalStep: 2,
          message: 'E310000000001: El RNC del receptor no existe',
          hint: 'support',
        }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(
      await screen.findByText(/La DGII indicó: E310000000001: El RNC del receptor no existe/),
    ).toBeDefined();
    expect(screen.getAllByText('La DGII no aceptó lo enviado en las pruebas.')).not.toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeDefined();
  });

  it('shows DGII’s words when it did not accept the printed representations', async () => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated({
          phase: 'blocked',
          activity: 'printed_rejected',
          portalStep: 5,
          message: 'El QR de la representación impresa no es válido',
          hint: 'support',
        }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(
      await screen.findByText(/La DGII indicó: El QR de la representación impresa no es válido/),
    ).toBeDefined();
    expect(
      screen.getAllByText('La DGII no aceptó las representaciones impresas.'),
    ).not.toHaveLength(0);
  });

  it('shows DGII’s words when it did not accept the sworn declaration', async () => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated({
          phase: 'blocked',
          activity: 'declaration_rejected',
          portalStep: 13,
          message: 'El representante no tiene relación con el RNC de la empresa',
          hint: 'representative',
        }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(
      await screen.findByText(
        /La DGII indicó: El representante no tiene relación con el RNC de la empresa/,
      ),
    ).toBeDefined();
    expect(screen.getAllByText('La DGII no aceptó la declaración jurada.')).not.toHaveLength(0);
  });

  it('says when it does not automate the stage yet', async () => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated({ phase: 'blocked', activity: 'step_not_automated', portalStep: 4 }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(await screen.findAllByText(/todavía no automatiza esta etapa/)).not.toHaveLength(0);
  });

  it('changes the kept password in a modal', async () => {
    const fetchMock = stubApi({
      '/api/certification': { status: 200, body: automated() },
      'PUT /api/certification/automation/password': { status: 200, body: automated() },
    });
    renderAsTenantPage(<CertificationView />);

    expect(
      await screen.findByText('La contraseña del portal de certificación está guardada.'),
    ).toBeDefined();
    expect(screen.queryByLabelText(/^Contraseña/)).toBeNull();
    click(screen.getByRole('button', { name: 'Cambiar contraseña' }));

    const dialog = await screen.findByRole('dialog', { name: 'Cambiar la contraseña del portal' });
    fireEvent.change(within(dialog).getByLabelText(/^Contraseña/), {
      target: { value: 'Nueva-Clave-2' },
    });
    click(within(dialog).getByRole('button', { name: 'Cambiar contraseña' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sentBody(fetchMock, 1)).toEqual({ password: 'Nueva-Clave-2' });
  });

  it('shows every stage done once DGII finished the certification', async () => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated(
          { phase: 'complete', activity: 'finished', portalStep: 15 },
          {
            hasPortalPassword: false,
          },
        ),
      },
    });
    renderAsTenantPage(<CertificationView />);

    expect(await screen.findByText('Todas las etapas están completas.')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Pausar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cambiar contraseña' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cambiar al asistente paso a paso' })).toBeNull();
  });

  it('says a certificate is needed when there is none', async () => {
    stubApi({
      '/api/certification': {
        status: 200,
        body: automated({ phase: 'idle' }, { certificateReady: false }),
      },
    });
    renderAsTenantPage(<CertificationView />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('link', { name: 'Subir el certificado' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Iniciar' }).hasAttribute('disabled')).toBe(true);
  });
});
