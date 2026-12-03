// One-off: a certificate used to record who uploaded it as a user's id; it now records an actor
// (`user:<id>` for a person, `apiClient:<id>` for an API key), because certificates are also
// uploaded through the API and the embeddable component. This rewrites every certificate still
// holding a bare user id.
//
// Run it right AFTER the release that reads actors is live, not before: the release before it
// reads this field as an id, and would meet the new text values. Between the release and this
// script, such a certificate's uploader shows as a raw id in the dashboard; nothing else changes.
//
// Dry run by default: it counts what it would change and writes nothing. Safe to run again.
//
//   npm run certificates:migrate-uploaders              (dry run)
//   npm run certificates:migrate-uploaders -- --apply   (writes)
import { parseArgs } from 'node:util';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { Certificate } from '../src/modules/certificates/certificate.model';

const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false } } });

const env = loadEnv();
await connectMongo(env.MONGODB_URI, createLogger('warn'));
try {
  // The field was an ObjectId: read the collection as it is stored, across every Organization.
  const { collection } = Certificate;
  const stale = { uploadedBy: { $type: 'objectId' } };
  const count = await collection.countDocuments(stale);

  if (count === 0) {
    console.log('Every certificate already records its uploader as an actor. Nothing to do.');
  } else {
    console.log(`${count} certificate(s) record their uploader as a bare user id.`);
    if (!values.apply) {
      console.log('\nDry run: nothing written. Run again with --apply to rewrite them.');
    } else {
      const result = await collection.updateMany(stale, [
        { $set: { uploadedBy: { $concat: ['user:', { $toString: '$uploadedBy' }] } } },
      ]);
      console.log(`\nRewrote ${result.modifiedCount} certificate(s).`);
    }
  }
} finally {
  await disconnectMongo();
}
