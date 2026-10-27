// Checks e-CF signing with an Organization's own uploaded certificate (implementation plans 2.4,
// 5.1–5.2): generates a sample document of each of DGII's ten types from the Organization, signs
// each through certificate custody (the key stays encrypted, and each signing is recorded in the
// Organization's signing log under the sample's e-NCF, by `system:ecf-check-signing`), then
// validates the signed document against its type's official XSD and verifies its signature
// against the active certificate. Nothing is sent to DGII.
//
// Local only, never built for Render: XSD validation needs the dev dependency xmllint-wasm and
// DGII's schemas from the test fixtures. `--out` writes the signed documents to a directory, e.g.
// to verify them with the JDK too (test/fixtures/xmldsig/DgiiReferenceVerifier.java).
//
//   npm run ecf:check-signing -- --rnc 131234567 [--out ./signed]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ECF_TYPES, rncSchema } from '@billingsoft/shared';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { Certificate } from '../src/modules/certificates/certificate.model';
import {
  createCertificateCustody,
  SigningRefusedError,
} from '../src/modules/certificates/certificateCustody';
import { createAwsKmsDataKeys } from '../src/modules/certificates/dataKeys';
import { createEcfSigning } from '../src/modules/ecf/ecfSigning';
import { Organization } from '../src/modules/organizations/organization.model';
import { runWithTenant } from '../src/tenancy/tenantContext';
import { dgiiXsdErrors } from '../test/dgiiXsd';
import { unsignedInvoice } from '../test/ecfInvoices';
import { verifiesXmlSignature } from '../test/xmlSignature';

const env = loadEnv();
const { values } = parseArgs({ options: { rnc: { type: 'string' }, out: { type: 'string' } } });
const rnc = rncSchema.safeParse(values.rnc);
if (!rnc.success) {
  console.error('Usage: ecf:check-signing -- --rnc <RNC of the Organization> [--out <directory>]');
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
    const now = () => new Date();
    const custody = createCertificateCustody({
      dataKeys: createAwsKmsDataKeys(env.AWS_REGION, env.KMS_KEY_ID),
      logger,
      now,
    });
    const signing = createEcfSigning({ custody, now });
    if (values.out) mkdirSync(values.out, { recursive: true });

    await runWithTenant(organizationId, async () => {
      const certificate = await Certificate.findOne({ status: 'active' });
      if (!certificate) throw new SigningRefusedError('no_active_certificate');
      const subject = certificate.subject.replaceAll('\n', ', ');
      console.log(`Certificate: ${subject}, valid until ${certificate.validTo.toISOString()}.`);

      for (const type of ECF_TYPES) {
        const sample = unsignedInvoice(type);
        const { fileName, xml } = await signing.sign({
          organizationId,
          invoice: {
            ...sample,
            issuer: {
              ...sample.issuer,
              rnc: organization.rnc,
              razonSocial: organization.razonSocial,
            },
          },
          actor: 'system:ecf-check-signing',
        });
        const xsdErrors = await dgiiXsdErrors(type, xml, { signed: true });
        const verifies = verifiesXmlSignature(xml, Buffer.from(certificate.certificateDer));
        if (values.out) writeFileSync(join(values.out, fileName), xml);

        console.log(
          `Type ${type} (${fileName}): XSD ${xsdErrors.length === 0 ? 'valid' : 'INVALID'}, ` +
            `signature ${verifies ? 'verifies' : 'DOES NOT VERIFY'}.`,
        );
        for (const error of xsdErrors) console.log(`  ${error}`);
        if (xsdErrors.length > 0 || !verifies) process.exitCode = 1;
      }
    });
  }
} catch (err) {
  if (!(err instanceof SigningRefusedError)) throw err;
  console.error(`Nothing was signed: the Organization cannot sign (${err.reason}).`);
  process.exitCode = 1;
} finally {
  await disconnectMongo();
}
