// Asks DGII whether it accepts BillingSoft's signature with an Organization's certificate: signs a
// fresh semilla from DGII_ENVIRONMENT through certificate custody (the key stays encrypted, and the
// signing is recorded in the Organization's signing log) and exchanges it for a DGII token. Prints
// DGII's verdict, never the token. This is implementation plan 2.2's acceptance check, and later
// a diagnostic for any Organization's certificate.
//
//   Locally:     npm run dgii:check-signature -- --rnc 131234567
//   On Render:   node dist/dgii-check-signature.js --rnc 131234567
import { parseArgs } from 'node:util';
import { rncSchema } from '@billingsoft/shared';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import {
  createCertificateCustody,
  SigningRefusedError,
} from '../src/modules/certificates/certificateCustody';
import { createAwsKmsDataKeys } from '../src/modules/certificates/dataKeys';
import { requestToken } from '../src/modules/dgii/authentication';
import { DgiiRequestError } from '../src/modules/dgii/http';
import { Organization } from '../src/modules/organizations/organization.model';
import { runWithTenant } from '../src/tenancy/tenantContext';

const env = loadEnv();
const { values } = parseArgs({ options: { rnc: { type: 'string' } } });
const rnc = rncSchema.safeParse(values.rnc);
if (!rnc.success) {
  console.error('Usage: dgii:check-signature -- --rnc <RNC of the Organization>');
  process.exit(1);
}

const logger = createLogger('warn');
await connectMongo(env.MONGODB_URI, logger);
try {
  const organization = await Organization.findOne({ rnc: rnc.data, isActive: true });
  if (!organization) {
    console.error(`No active Organization has RNC ${rnc.data}.`);
    process.exitCode = 1;
  } else {
    const organizationId = organization._id;
    const custody = createCertificateCustody({
      dataKeys: createAwsKmsDataKeys(env.AWS_REGION, env.KMS_KEY_ID),
      logger,
      now: () => new Date(),
    });
    const token = await runWithTenant(organizationId, () =>
      requestToken({ environment: env.DGII_ENVIRONMENT }, (digest) =>
        custody.sign({
          organizationId,
          digest,
          documentRef: 'semilla',
          actor: 'system:dgii-check-signature',
        }),
      ),
    );
    console.log(
      `DGII (${env.DGII_ENVIRONMENT}) accepted the signature of ${organization.razonSocial}: ` +
        `token issued ${token.issuedAt.toISOString()}, valid until ${token.expiresAt.toISOString()}.`,
    );
  }
} catch (err) {
  if (err instanceof DgiiRequestError) {
    console.error(
      `DGII (${env.DGII_ENVIRONMENT}) refused it (HTTP ${err.status}): ${err.dgiiMessage}`,
    );
  } else if (err instanceof SigningRefusedError) {
    console.error(`Nothing was sent: the Organization cannot sign (${err.reason}).`);
  } else {
    throw err;
  }
  process.exitCode = 1;
} finally {
  await disconnectMongo();
}
