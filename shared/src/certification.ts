import { z } from 'zod';
import { dgiiEnvironmentSchema, type DgiiEnvironment } from './dgii';

/**
 * Contracts of the e-CF issuer certification wizard: DGII's process for authorizing an Organization
 * to issue e-CF ("Proceso de Certificación para ser Emisor Electrónico", DGII, July 2025), which has
 * fifteen steps in DGII's certification portal. The wizard groups them into stages, does what
 * BillingSoft can do for the Organization (signing DGII's files, generating and sending its test
 * documents) and tells it what only it can do in DGII's portal.
 *
 * Stages, with the portal steps (in the order DGII's flow has them):
 * - `requirements`: before the portal: the certificate, and the Oficina Virtual's side.
 * - `application`: 1, the Postulación.
 * - `data_tests`: 2, the test e-CFs from DGII's data set.
 * - `approval_tests`: 3, the commercial approvals from DGII's data set.
 * - `simulation`: 4, documents issued like real operations (a sample sale of each type DGII asks).
 * - `printed`: 5 and 6, their printed representations.
 * - `communication`: 7 to 11, DGII calling the Organization's reception and approval URLs.
 * - `production`: 12 to 15, production URLs, sworn declaration, final check.
 */
export const CERTIFICATION_STAGES = [
  'requirements',
  'application',
  'data_tests',
  'approval_tests',
  'simulation',
  'printed',
  'communication',
  'production',
] as const;
export const certificationStageSchema = z.enum(CERTIFICATION_STAGES);
export type CertificationStage = z.infer<typeof certificationStageSchema>;

/**
 * What only the Organization can confirm, because it happens in DGII's portal or Oficina Virtual,
 * and the stage each belongs to. A stage is done when its confirmations are.
 */
export const CERTIFICATION_CONFIRMATIONS = {
  ofv_ready: 'requirements',
  application_accepted: 'application',
  consumer_invoices_uploaded: 'data_tests',
  printed_uploaded: 'printed',
  printed_approved: 'printed',
  test_urls_confirmed: 'communication',
  reception_test_passed: 'communication',
  approval_reception_passed: 'communication',
  production_urls_confirmed: 'production',
  declaration_submitted: 'production',
  certification_finished: 'production',
} as const satisfies Record<string, CertificationStage>;
export const CONFIRMATION_KEYS = Object.keys(
  CERTIFICATION_CONFIRMATIONS,
) as (keyof typeof CERTIFICATION_CONFIRMATIONS)[];
export type ConfirmationKey = keyof typeof CERTIFICATION_CONFIRMATIONS;
export const confirmationKeySchema = z.enum(
  CONFIRMATION_KEYS as [ConfirmationKey, ...ConfirmationKey[]],
);

/**
 * The two ways of completing the certification: `guided` (the wizard: BillingSoft does what it can,
 * the Organization does the rest in DGII's portal) and `automated` (BillingSoft signs in to DGII's
 * certification portal with the Organization's credentials and does the whole process).
 */
export const CERTIFICATION_MODES = ['guided', 'automated'] as const;
export const certificationModeSchema = z.enum(CERTIFICATION_MODES);
export type CertificationMode = z.infer<typeof certificationModeSchema>;

/** `POST /api/certification/start` (with the way chosen) and `PUT /api/certification/mode`. */
export const certificationModeRequestSchema = z.object({ mode: certificationModeSchema });
export type CertificationModeRequest = z.infer<typeof certificationModeRequestSchema>;

/** `PUT /api/certification/automation/password`: the password the Organization created for DGII's portal. */
export const portalPasswordRequestSchema = z.object({
  password: z
    .string()
    .min(1, 'Escriba la contraseña del portal de certificación de la DGII.')
    .max(200, 'La contraseña es demasiado larga.'),
});
export type PortalPasswordRequest = z.infer<typeof portalPasswordRequestSchema>;

/** The number of steps in DGII's certification portal, which shows the one the Organization is at. */
export const PORTAL_STEP_COUNT = 15;

/**
 * The portal's steps each stage groups (the portal's progress bar, in order), so the automated
 * mode can show where DGII's portal is with the same stages the wizard has. `requirements` happens
 * before the portal.
 */
export const PORTAL_STEP_STAGES = {
  requirements: [],
  application: [1],
  data_tests: [2],
  approval_tests: [3],
  simulation: [4],
  printed: [5, 6],
  communication: [7, 8, 9, 10, 11],
  production: [12, 13, 14, 15],
} as const satisfies Record<CertificationStage, readonly number[]>;

/** The stage a portal step belongs to (`PORTAL_STEP_STAGES`). */
export function stageOfPortalStep(step: number): CertificationStage | undefined {
  return CERTIFICATION_STAGES.find((stage) =>
    (PORTAL_STEP_STAGES[stage] as readonly number[]).includes(step),
  );
}

/**
 * Where the automated certification stands. BillingSoft works on it in the background, so the
 * Organization can leave the page:
 * - `idle`: not started, or paused.
 * - `needs_password`: BillingSoft has no valid password for the portal.
 * - `running`: BillingSoft is working in the portal now (`activity` says on what).
 * - `waiting`: DGII has to answer, or the portal could not be reached; BillingSoft checks again on
 *   its own.
 * - `blocked`: DGII refused something, or the step needs the Organization: `message` says what. It
 *   goes on when the Organization retries.
 * - `complete`: DGII's portal shows the certification finished.
 */
export const AUTOMATION_PHASES = [
  'idle',
  'needs_password',
  'running',
  'waiting',
  'blocked',
  'complete',
] as const;
export type AutomationPhase = (typeof AUTOMATION_PHASES)[number];

/**
 * What the automation is doing, or did last: what the Organization is told while it works. Each
 * names one thing BillingSoft does in DGII's portal, or why it stopped.
 */
export const AUTOMATION_ACTIVITIES = [
  'starting',
  'generating_application',
  'signing_application',
  'uploading_application',
  'awaiting_review',
  'retrying_application',
  'application_rejected',
  'preparing_test_set',
  'sending_test_set',
  'uploading_consumer_invoices',
  'test_set_rejected',
  'generating_printed',
  'uploading_printed',
  'printed_rejected',
  'generating_declaration',
  'signing_declaration',
  'uploading_declaration',
  'declaration_rejected',
  'confirming_urls',
  'starting_reception_test',
  'communication_rejected',
  'step_not_automated',
  'password_rejected',
  'portal_unreachable',
  'portal_error',
  'finished',
] as const;
export type AutomationActivity = (typeof AUTOMATION_ACTIVITIES)[number];

/**
 * What the Organization can do about an error the automation cannot fix itself (`blocked`):
 * update its representative or its RNC's standing in the Oficina Virtual, have the representative
 * activate their own Oficina Virtual, check its certificate,
 * wait for DGII's portal, or contact support (BillingSoft's own fault, or a message it does not
 * know).
 */
export const AUTOMATION_HINTS = [
  'representative',
  'representative_ofv',
  'certificate',
  'rnc_status',
  'portal_down',
  'support',
  'unknown',
] as const;
export type AutomationHint = (typeof AUTOMATION_HINTS)[number];

export const automationProgressSchema = z.object({
  phase: z.enum(AUTOMATION_PHASES),
  activity: z.enum(AUTOMATION_ACTIVITIES).optional(),
  /** The step DGII's portal shows (1 to 15), once BillingSoft has signed in. */
  portalStep: z.number().int().min(1).max(PORTAL_STEP_COUNT).optional(),
  /** DGII's or the portal's own words for the error that stopped it, when it gave any. */
  message: z.string().optional(),
  /** What the Organization can do about it (`blocked`). */
  hint: z.enum(AUTOMATION_HINTS).optional(),
  /** When BillingSoft checks the portal again on its own (`waiting`). */
  /** When the automation last changed. */
  updatedAt: z.iso.datetime().optional(),
});
export type AutomationProgress = z.infer<typeof automationProgressSchema>;

/**
 * Where an Organization's certification stands, for the software that follows it through the API
 * (`GET /v1/certification`, a partner's customer list) — in terms that do not change when DGII
 * changes its portal:
 * - `not_started`: nothing has begun.
 * - `in_progress`: BillingSoft is working on it, or DGII is reviewing what it sent.
 * - `needs_action`: waiting for a person (the portal password, a fix DGII asked for, or starting it).
 * - `complete`: DGII finished the process, and the Organization is not in production yet: BillingSoft
 *   moves one that did it in the automated way as soon as it sees it finished, so this is only an
 *   instant for it (and stays so if the move failed); an operator moves one that did it in the
 *   guided way.
 * - `certified`: in production.
 */
export const CERTIFICATION_PROCESS_STATUSES = [
  'not_started',
  'in_progress',
  'needs_action',
  'complete',
  'certified',
] as const;

export const certificationProcessSchema = z.object({
  status: z.enum(CERTIFICATION_PROCESS_STATUSES),
  /** Where the automation is; absent before it starts and once certified. */
  phase: z.enum(AUTOMATION_PHASES).optional(),
  /** The stage it is at: portal steps are DGII's own numbering, which this hides. */
  stage: certificationStageSchema.optional(),
  /** What BillingSoft is doing, or did last. */
  activity: z.enum(AUTOMATION_ACTIVITIES).optional(),
  /** DGII's own words for what stopped it, when it gave any (`needs_action`). */
  message: z.string().optional(),
  /** What the Organization can do about it. */
  hint: z.enum(AUTOMATION_HINTS).optional(),
  /** When the process last changed. */
  updatedAt: z.iso.datetime().optional(),
});
export type CertificationProcess = z.infer<typeof certificationProcessSchema>;

const STATUS_OF_PHASE: Record<AutomationPhase, CertificationProcess['status']> = {
  idle: 'needs_action',
  needs_password: 'needs_action',
  blocked: 'needs_action',
  running: 'in_progress',
  waiting: 'in_progress',
  complete: 'complete',
};

/**
 * The process as the API reports it, from the Organization's DGII environment, whether it started
 * the certification, and where the automation stands (`automationProgressOf`).
 */
export function certificationProcessOf(
  environment: DgiiEnvironment,
  started: boolean,
  automation: AutomationProgress,
): CertificationProcess {
  if (environment === 'ecf') return { status: 'certified' };
  if (!started) return { status: 'not_started' };
  const { phase, activity, message, hint, updatedAt, portalStep } = automation;
  return {
    status: STATUS_OF_PHASE[phase],
    phase,
    stage: portalStep ? stageOfPortalStep(portalStep) : 'requirements',
    activity,
    message,
    hint,
    updatedAt,
  };
}

/** `GET /v1/certification`, and what its other routes answer. */
export const apiCertificationResponseSchema = z.object({ process: certificationProcessSchema });
export type ApiCertificationResponse = z.infer<typeof apiCertificationResponseSchema>;

/** The software as DGII's application form asks for it. */
export const CERTIFICATION_SOFTWARE = { name: 'BillingSoft', version: '1' } as const;

/** DGII's two test data sets, each an Excel file the Organization downloads from the portal. */
export const CERTIFICATION_SETS = ['data', 'approvals'] as const;
export const certificationSetSchema = z.enum(CERTIFICATION_SETS);
export type CertificationSet = z.infer<typeof certificationSetSchema>;

/**
 * What each document of a set is: an e-CF; the summary (RFCE) of a consumer invoice under
 * DOP 250,000; that invoice's full e-CF (`consumer`), which is not sent to DGII's reception but
 * uploaded in its portal once the summary is accepted; or a commercial approval.
 */
export const SET_DOCUMENT_KINDS = ['ecf', 'rfce', 'consumer', 'acecf'] as const;

/** Where a set document stands: not sent yet, with DGII, or DGII's verdict. */
export const SET_DOCUMENT_STATUSES = [
  'ready',
  'in_process',
  'accepted',
  'conditionally_accepted',
  'rejected',
] as const;
export const setDocumentStatusSchema = z.enum(SET_DOCUMENT_STATUSES);
export type SetDocumentStatus = z.infer<typeof setDocumentStatusSchema>;

/**
 * Where sending a set stands: `ready` (nothing sent), `sending`, `blocked` (DGII rejected a
 * document: its rules make the Organization download a new set), or `complete`.
 */
export const SET_PHASES = ['ready', 'sending', 'blocked', 'complete'] as const;

export const setProgressSchema = z.object({
  phase: z.enum(SET_PHASES),
  documents: z.array(
    z.object({
      /** The e-NCF (an approval's, the e-CF it decides on). */
      key: z.string(),
      kind: z.enum(SET_DOCUMENT_KINDS),
      /** The e-CF type, `32` for a summary too. */
      type: z.string(),
      status: setDocumentStatusSchema,
      /** DGII's reasons, when it gave any. */
      messages: z.array(z.string()),
    }),
  ),
});
export type SetProgress = z.infer<typeof setProgressSchema>;

/**
 * What stage 4 asks for, per kind of document, as DGII's portal counts it (the portal's own
 * counters are authoritative if it changes them).
 */
export const SIMULATION_REQUIREMENTS = [
  { id: '31', required: 4 },
  { id: '32_large', required: 2 },
  { id: '33', required: 1 },
  { id: '34', required: 2 },
  { id: '41', required: 2 },
  { id: '43', required: 2 },
  { id: '44', required: 2 },
  { id: '45', required: 2 },
  { id: '46', required: 2 },
  { id: '47', required: 2 },
  { id: '32_summary', required: 4 },
] as const;
export const simulationRequirementIdSchema = z.enum(
  SIMULATION_REQUIREMENTS.map((requirement) => requirement.id) as [
    (typeof SIMULATION_REQUIREMENTS)[number]['id'],
    ...(typeof SIMULATION_REQUIREMENTS)[number]['id'][],
  ],
);
export type SimulationRequirementId = z.infer<typeof simulationRequirementIdSchema>;

/**
 * Where one kind of stage 4 stands: `complete` (DGII accepted enough), `in_process` (DGII is
 * validating one), `rejected` (DGII rejected the latest one, and it is not retried until the
 * Organization asks), or `pending` (more to issue).
 */
export const SIMULATION_REQUIREMENT_STATUSES = [
  'pending',
  'in_process',
  'rejected',
  'complete',
] as const;

/**
 * Where generating stage 4 stands: `ready` (a document to issue next), `waiting` (only DGII's
 * verdicts are missing), `blocked` (nothing more can be issued until the Organization retries a
 * rejected kind), or `complete`.
 */
export const SIMULATION_PHASES = ['ready', 'waiting', 'blocked', 'complete'] as const;

export const simulationProgressSchema = z.object({
  phase: z.enum(SIMULATION_PHASES),
  requirements: z.array(
    z.object({
      id: simulationRequirementIdSchema,
      required: z.number().int(),
      accepted: z.number().int(),
      status: z.enum(SIMULATION_REQUIREMENT_STATUSES),
      /** DGII's reasons for the latest rejection, when the kind is `rejected`. */
      messages: z.array(z.string()),
      /** The latest accepted document of the kind: its printed representation is what DGII asks for. */
      documentId: z.string().optional(),
    }),
  ),
});
export type SimulationProgress = z.infer<typeof simulationProgressSchema>;

/**
 * `POST /api/certification/simulation/advance`. `retry`: the kinds DGII rejected are tried again
 * (once each, until DGII rejects one again).
 */
export const advanceSimulationRequestSchema = z.object({ retry: z.boolean() });
export type AdvanceSimulationRequest = z.infer<typeof advanceSimulationRequestSchema>;

export const certificationStateSchema = z.object({
  /** Whether the Organization started the process: until then, only what starting does is offered. */
  started: z.boolean(),
  /** The DGII environment the Organization's documents go to: `certecf` once started. */
  environment: dgiiEnvironmentSchema,
  /** The way the Organization chose; `guided` until it chooses. */
  mode: certificationModeSchema,
  /** Whether BillingSoft holds the password of the Organization's DGII certification portal account. */
  hasPortalPassword: z.boolean(),
  /** Where the automated mode stands (`idle` while the Organization has not started it). */
  automation: automationProgressSchema,
  /** Whether it has a certificate that can sign now. */
  certificateReady: z.boolean(),
  stages: z.array(
    z.object({
      stage: certificationStageSchema,
      status: z.enum(['done', 'current', 'upcoming']),
      /** The Organization said it completed the stage (in DGII's portal, or before using the wizard). */
      markedComplete: z.boolean(),
      confirmations: z.array(z.object({ key: confirmationKeySchema, done: z.boolean() })),
    }),
  ),
  /** Absent until the Organization imports DGII's data set. */
  dataSet: setProgressSchema.optional(),
  approvalSet: setProgressSchema.optional(),
  simulation: simulationProgressSchema,
  /** What the Organization enters in DGII's forms. */
  forms: z.object({
    softwareName: z.string(),
    softwareVersion: z.string(),
    receptionUrl: z.string(),
    approvalUrl: z.string(),
  }),
});
export type CertificationState = z.infer<typeof certificationStateSchema>;

/** `PUT /api/certification/confirmations/:key` and `PUT /api/certification/stages/:stage`. */
export const confirmRequestSchema = z.object({ done: z.boolean() });
export type ConfirmRequest = z.infer<typeof confirmRequestSchema>;

/** A file DGII's portal generated (the application, the sworn declaration), for BillingSoft to sign. */
export const signFileRequestSchema = z.object({
  xml: z
    .string()
    .min(1, 'Seleccione el archivo XML que generó el portal de la DGII.')
    .max(100_000, 'El archivo es demasiado grande para ser el generado por la DGII.'),
});
export type SignFileRequest = z.infer<typeof signFileRequestSchema>;

export const signedFileResponseSchema = z.object({ fileName: z.string(), xml: z.string() });
export type SignedFileResponse = z.infer<typeof signedFileResponseSchema>;

/** The Excel set DGII gives (its bytes as base64, as every upload of the API). */
const MAX_SET_BASE64_LENGTH = 2_000_000;
export const importSetRequestSchema = z.object({
  xlsx: z
    .base64('El archivo no es válido.')
    .min(1, 'Seleccione el archivo Excel del set de datos.')
    .max(MAX_SET_BASE64_LENGTH, 'El archivo es demasiado grande para ser un set de datos.'),
});
export type ImportSetRequest = z.infer<typeof importSetRequestSchema>;
