import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import mongoose, { Schema } from 'mongoose';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  KEPT_MODELS_NAMING_AN_ORGANIZATION,
  PURGED_GLOBAL_MODELS,
} from '../src/db/purgeOrganization';
import { isRetained } from '../src/modules/documents/retention';
import { isTenantScoped, tenantScopedPlugin } from '../src/tenancy/tenantScopedPlugin';

/**
 * The only models allowed to be global (BILLINGSOFT_ARCHITECTURE.md §5.1.1). Adding one here is a
 * design decision, not a way to make this test pass: everything else is tenant-owned.
 */
const GLOBAL_MODELS = new Set([
  'Organization',
  'User',
  'OrganizationMembership',
  // An invitation is opened by someone with no Organization in context; every query names it.
  'Invitation',
  'ApiClient',
  // A partner's request to manage an Organization: it is between the two (§6.4).
  'LinkRequest',
  // Opened by the one-time secret in a link, before any Organization is in context (§6.5).
  'EmbedSession',
  'Session',
  'AuthToken',
  // BillingSoft's own operators, deliberately outside every Organization (§5.4).
  'PlatformUser',
  // What operators did; their actions span Organizations, and some (a login) concern none.
  'PlatformAuditEvent',
  // Marketing-site visitors: no Organization exists for them.
  'ContactRequest',
  // The DirectoryCache: DGII's public directory of electronic issuers, the same for everyone.
  'DirectoryEntry',
  // Operations monitoring concerns the platform as a whole (implementation plan 12.1).
  'OperationalAlert',
  'ProbeState',
  'ProbeTotals',
  // What BillingSoft charges its Organizations: the platform's own books, with an explicit
  // `organizationId` where a record concerns one (§4.6).
  'PlanPrice',
  'BillingSettings',
  'BillingCharge',
  'BillingPayment',
  'TransferRequest',
  'Counter',
  // Card collection through HandyPay: the platform's own books (§4.6), naming the Organization.
  'CollectionMandate',
  'PackOrder',
  'PriceChange',
  'TermsAcceptance',
  'ProviderEvent',
]);

/**
 * Fiscal records kept for their retention period (BILLINGSOFT_ARCHITECTURE.md §3.8, plan 4.3): an
 * issued document and everything DGII was sent or answered about it, and the documents and
 * approvals other taxpayers sent (plan 7.1). Adding a model here is how a new kind of fiscal record
 * gets the same protection.
 */
const RETAINED_MODELS = [
  'EcfDocument',
  'DgiiSubmission',
  'SequenceAnnulment',
  'ReceivedDocument',
  'BuyerApproval',
  'ApprovalDelivery',
];

/** Why `schema` is not safely tenant-scoped; empty when it is. */
function tenantIsolationProblems(schema: Schema): string[] {
  const problems: string[] = [];
  if (!isTenantScoped(schema)) problems.push('tenantScopedPlugin is not applied');
  if (!schema.path('organizationId')?.isRequired) problems.push('organizationId is not required');
  for (const [fields, options] of schema.indexes()) {
    if (options?.unique && !('organizationId' in fields)) {
      problems.push(`unique index ${JSON.stringify(fields)} does not include organizationId`);
    }
  }
  return problems;
}

/** What this test needs from a model. */
interface RegisteredModel {
  modelName: string;
  schema: Schema;
}

/** Every Mongoose model the application defines: all `src/**\/*.model.ts` files, imported. */
async function loadApplicationModels(): Promise<RegisteredModel[]> {
  const srcDir = fileURLToPath(new URL('../src/', import.meta.url));
  const modelFiles = readdirSync(srcDir, { recursive: true, encoding: 'utf8' }).filter((file) =>
    file.endsWith('.model.ts'),
  );
  await Promise.all(modelFiles.map((file) => import(`${srcDir}${file}`)));
  return mongoose.modelNames().map((name) => mongoose.model(name));
}

describe('tenantIsolationProblems (the checker itself)', () => {
  it('flags a schema without the tenant plugin', () => {
    expect(tenantIsolationProblems(new Schema({ name: String }))).toEqual([
      'tenantScopedPlugin is not applied',
      'organizationId is not required',
    ]);
  });

  it('flags a unique index that ignores the Organization', () => {
    const pathLevel = new Schema({ code: { type: String, unique: true } });
    pathLevel.plugin(tenantScopedPlugin);
    const compound = new Schema({ code: String, year: Number });
    compound.plugin(tenantScopedPlugin);
    compound.index({ code: 1, year: 1 }, { unique: true });

    expect(tenantIsolationProblems(pathLevel)).toEqual([
      'unique index {"code":1} does not include organizationId',
    ]);
    expect(tenantIsolationProblems(compound)).toEqual([
      'unique index {"code":1,"year":1} does not include organizationId',
    ]);
  });

  it('accepts a tenant schema whose unique indexes include the Organization', () => {
    const schema = new Schema({ code: String });
    schema.plugin(tenantScopedPlugin);
    schema.index({ organizationId: 1, code: 1 }, { unique: true });

    expect(tenantIsolationProblems(schema)).toEqual([]);
  });
});

describe('every application model', () => {
  let models: RegisteredModel[];

  beforeAll(async () => {
    models = await loadApplicationModels();
  });

  it('is either on the global allowlist or safely tenant-scoped', () => {
    const problems = models
      .filter((model) => !GLOBAL_MODELS.has(model.modelName))
      .flatMap((model) =>
        tenantIsolationProblems(model.schema).map((problem) => `${model.modelName}: ${problem}`),
      );

    expect(problems).toEqual([]);
  });

  it('includes every allowlisted global model (the allowlist names nothing stale)', () => {
    const names = models.map((model) => model.modelName);
    expect(names).toEqual(expect.arrayContaining([...GLOBAL_MODELS]));
  });

  it('protects every fiscal record from deletion, and lets no index expire one', () => {
    const problems = RETAINED_MODELS.flatMap((name) => {
      const model = models.find((candidate) => candidate.modelName === name);
      if (!model) return [`${name} is not a model`];
      return [
        ...(isRetained(model.schema) ? [] : [`${name}: retainedPlugin is not applied`]),
        ...model.schema
          .indexes()
          .filter(([, options]) => options?.expireAfterSeconds !== undefined || options?.expires)
          .map(([fields]) => `${name}: TTL index ${JSON.stringify(fields)} would delete records`),
      ];
    });

    expect(problems).toEqual([]);
  });

  it('is removed with a customer for testing, or deliberately kept: none is forgotten when one is deleted', () => {
    const problems = models
      .filter(
        (model) =>
          model.schema.path('organizationId') &&
          !isTenantScoped(model.schema) &&
          !(PURGED_GLOBAL_MODELS as readonly string[]).includes(model.modelName) &&
          !(KEPT_MODELS_NAMING_AN_ORGANIZATION as readonly string[]).includes(model.modelName),
      )
      .map((model) => `${model.modelName} names an Organization and is neither purged nor kept`);

    expect(problems).toEqual([]);
    for (const name of [...PURGED_GLOBAL_MODELS, ...KEPT_MODELS_NAMING_AN_ORGANIZATION]) {
      expect(models.map((model) => model.modelName)).toContain(name);
    }
  });

  it('includes tenant-scoped models, so the check above is not vacuous', () => {
    const tenantModels = models.filter((model) => isTenantScoped(model.schema));
    expect(tenantModels.map((model) => model.modelName)).toEqual(
      expect.arrayContaining(['Sequence', 'Role', 'Certificate', 'SigningEvent']),
    );
  });
});
