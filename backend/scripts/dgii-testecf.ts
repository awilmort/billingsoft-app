// Exercises BillingSoft's DGII client against DGII for real, with an Organization's own uploaded
// certificate (implementation plans 3.1–3.3, 4.1–4.3): the session, issuing (an e-NCF from the
// Organization's range, stored), submission and polling, cancellation (ANECF), and the lookups.
// Every signing goes through certificate custody and is recorded in the Organization's signing log.
//
// Local only, never built for Render: the sample documents come from the test fixtures. Meant for
// DGII_ENVIRONMENT=testecf, where every taxpayer enabled for pre-certification has the e-NCFs
// 1–10,000,000 of every type (type 32: 1–50,000,000), expiring 31-12-2028 (32 and 34: never), and
// nothing has fiscal effect. The first `submit` of a type records part of that range for the
// Organization. A note (33, 34) modifies a document submitted earlier: `--references` its e-NCF.
//
//   npm run dgii:testecf -- --rnc 131234567 submit --type 31|32|…|47 [--total 1500]
//   npm run dgii:testecf -- --rnc 131234567 submit --type 34 --references E310000000123 [--modification void]
//   npm run dgii:testecf -- --rnc 131234567 annul --type 31 --from 9000000 --to 9000009
//   npm run dgii:testecf -- --rnc 131234567 trackids --encf E310000000123
//   npm run dgii:testecf -- --rnc 131234567 estado --encf E310000000123 [--buyer 101000002] [--code Ab3x+Z]
//   npm run dgii:testecf -- --rnc 131234567 directory [--for 101000002]
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import type { Types } from 'mongoose';
import {
  ECF_TYPE_RULES,
  ecfTypeSchema,
  MODIFICATIONS,
  rncSchema,
  type Modification,
} from '@billingsoft/shared';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { dominicanDate } from '../src/lib/dominicanTime';
import { createLogger } from '../src/lib/logger';
import {
  createCertificateCustody,
  SigningRefusedError,
} from '../src/modules/certificates/certificateCustody';
import { createAwsKmsDataKeys } from '../src/modules/certificates/dataKeys';
import { createDgiiClient } from '../src/modules/dgii/dgiiClient';
import { DgiiRequestError } from '../src/modules/dgii/http';
import { createDgiiSessions } from '../src/modules/dgii/sessions';
import { createDirectory } from '../src/modules/directory/directory.service';
import { EcfDocument } from '../src/modules/documents/ecfDocument.model';
import { createIssuing, type DocumentDraft } from '../src/modules/documents/issuing.service';
import { EcfInvoiceError } from '../src/modules/ecf/ecfInvoice';
import { createEcfSigning } from '../src/modules/ecf/ecfSigning';
import { Organization } from '../src/modules/organizations/organization.model';
import {
  AnnulmentRefusedError,
  createAnnulments,
} from '../src/modules/sequences/annulment.service';
import { Sequence } from '../src/modules/sequences/sequence.model';
import { createSequences } from '../src/modules/sequences/sequences.service';
import { DgiiSubmission } from '../src/modules/transmission/dgiiSubmission.model';
import { createTransmission } from '../src/modules/transmission/transmission.service';
import { runWithTenant } from '../src/tenancy/tenantContext';
import { MIXED_RATES, sampleDraft, SINGLE_LINE } from '../test/ecfInvoices';

const USAGE = 'Usage: dgii:testecf -- --rnc <RNC> submit|annul|trackids|estado|directory [options]';
const ACTOR = 'system:dgii-testecf';

/** DGII's pre-certification ranges ("Descripción Técnica Servicios DGII", January 2026). */
const TESTECF_RANGE_END = { consumer: 50_000_000, other: 10_000_000 };
const TESTECF_EXPIRY = '2028-12-31';

const env = loadEnv();
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    rnc: { type: 'string' },
    type: { type: 'string' },
    total: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    encf: { type: 'string' },
    references: { type: 'string' },
    modification: { type: 'string' },
    buyer: { type: 'string' },
    code: { type: 'string' },
    for: { type: 'string' },
  },
});
const rnc = rncSchema.safeParse(values.rnc);
const parsedType = ecfTypeSchema.safeParse(values.type ?? '31');
const [command] = positionals;
if (!rnc.success || !parsedType.success || !command) {
  console.error(USAGE);
  process.exit(1);
}

const logger = createLogger('warn');
const now = () => new Date();
const environment = env.DGII_ENVIRONMENT;
const custody = createCertificateCustody({
  dataKeys: createAwsKmsDataKeys(env.AWS_REGION, env.KMS_KEY_ID),
  logger,
  now,
});
const sessions = createDgiiSessions({ environment, custody, now });
const client = createDgiiClient({ environment, sessions });
const sequences = createSequences({ logger, now });
const issuing = createIssuing({
  sequences,
  ecfSigning: createEcfSigning({ custody, now }),
  logger,
  now,
});
const transmission = createTransmission({ environment, client, logger, now });
const annulments = createAnnulments({ environment, client, custody, logger, now });
const type = parsedType.data;
const rules = ECF_TYPE_RULES[type];
const show = (value: unknown) => console.log(JSON.stringify(value, null, 2));

/**
 * Records DGII's pre-certification range of `type` for the Organization, the first time: from a
 * starting point that changes with time, so a fresh local database does not reuse e-NCFs DGII has
 * already received from earlier runs.
 */
async function ensureTestecfRange() {
  if (await Sequence.exists({ documentType: type })) return;
  const rangeEnd = type === '32' ? TESTECF_RANGE_END.consumer : TESTECF_RANGE_END.other;
  const expiresOn = rules.sequenceExpires ? TESTECF_EXPIRY : undefined;
  const rangeStart = (Math.floor(Date.now() / 1000) % (rangeEnd / 2)) + 1;
  await sequences.record({ documentType: type, rangeStart, rangeEnd, expiresOn });
  console.log(`Recorded the testecf range ${rangeStart}–${rangeEnd} of type ${type}.`);
}

/** What a note modifies: the document `--references` names, issued here earlier. */
async function reference(): Promise<DocumentDraft['reference']> {
  if (rules.reference.presence !== 'required') return undefined;
  if (!values.references) {
    throw new Error(`A type ${type} modifies a document: --references <its e-NCF>.`);
  }
  const original = await EcfDocument.findOne({ encf: values.references });
  if (!original) throw new Error(`${values.references} was not issued here.`);
  const modification = (values.modification ?? 'correctsAmounts') as Modification;
  if (!(modification in MODIFICATIONS)) {
    throw new Error(`--modification is one of ${Object.keys(MODIFICATIONS).join(', ')}.`);
  }
  return { ncf: original.encf, issuedOn: original.issuedOn, modification };
}

async function submit(organization: { _id: Types.ObjectId; rnc: string; razonSocial: string }) {
  await ensureTestecfRange();
  // The type's sample, at every rate where the type admits them all; or one line of `--total`.
  const lines = values.total
    ? [{ ...SINGLE_LINE[0]!, unitPrice: (Number(values.total) / 1.18).toFixed(2) }]
    : MIXED_RATES.every((line) => rules.lineTaxes.includes(line.tax))
      ? MIXED_RATES
      : undefined;
  const sample = sampleDraft(type, lines);
  const document = await issuing.issue({
    draft: {
      ...sample,
      issuedOn: dominicanDate(new Date()),
      issuer: { ...sample.issuer, rnc: organization.rnc, razonSocial: organization.razonSocial },
      // DGII knows the Organization's own RNC: it stands in for a buyer identified by RNC.
      buyer: sample.buyer?.rnc
        ? { ...sample.buyer, rnc: organization.rnc, razonSocial: 'Comprador de prueba' }
        : sample.buyer,
      reference: await reference(),
    },
    actor: ACTOR,
  });
  console.log(`Issued ${document.encf}.`);
  let submission = await transmission.submit({ documentId: document._id, actor: ACTOR });
  console.log(`Submitted ${submission.encf} by the ${submission.route} route.`);

  while (submission.status === 'in_process') {
    console.log(
      `TrackId ${submission.trackId}: in process; asking again at ${submission.nextPollAt?.toISOString()}.`,
    );
    await sleep(Math.max(0, submission.nextPollAt!.getTime() - Date.now()));
    await transmission.pollDue();
    submission = (await DgiiSubmission.findById(submission._id))!;
  }
  show(submission.toObject());
}

async function annul() {
  const annulment = await annulments.annul({
    ranges: [{ documentType: type, from: Number(values.from), to: Number(values.to) }],
    actor: ACTOR,
  });
  const { ranges, count, fileName, dgiiResponse, outcome } = annulment;
  show({ ranges, count, fileName, dgiiResponse, outcome });
}

await connectMongo(env.MONGODB_URI, logger);
try {
  const organization = await Organization.findOne({ rnc: rnc.data, isActive: true });
  if (!organization) throw new Error(`No active Organization has RNC ${rnc.data}.`);
  console.log(`${organization.razonSocial} on DGII ${environment}:`);

  await runWithTenant(organization._id, async () => {
    switch (command) {
      case 'submit':
        return submit(organization);
      case 'annul':
        return annul();
      case 'trackids':
        return show(await client.trackIds(organization.rnc, values.encf ?? ''));
      case 'estado':
        return show(
          await client.documentStatus({
            issuerRnc: organization.rnc,
            encf: values.encf ?? '',
            buyerRnc: values.buyer,
            securityCode: values.code,
          }),
        );
      case 'directory': {
        const directory = createDirectory({ environment, client, logger, now });
        if (values.for) return show(await directory.lookup(values.for));
        return console.log(`Directory cache refreshed: ${await directory.refresh()} entries.`);
      }
      default:
        throw new Error(USAGE);
    }
  });
} catch (err) {
  if (err instanceof DgiiRequestError) {
    console.error(`DGII (${environment}) refused it (HTTP ${err.status}): ${err.dgiiMessage}`);
  } else if (err instanceof AnnulmentRefusedError) {
    console.error(`Nothing was sent: ${err.problems.join('; ')}.`);
  } else if (err instanceof EcfInvoiceError) {
    console.error(
      `Nothing was issued: ${err.issues.map((i) => `${i.path} ${i.message}`).join('; ')}.`,
    );
  } else if (err instanceof SigningRefusedError) {
    console.error(`Nothing was sent: the Organization cannot sign (${err.reason}).`);
  } else {
    console.error((err as Error).message);
  }
  process.exitCode = 1;
} finally {
  await disconnectMongo();
}
