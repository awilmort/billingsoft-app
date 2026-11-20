// One-off: received documents now keep the DGII environment their Organization was in when it
// received them, so that in production only the ones received in production are shown (the fresh
// start). Documents received before that have none. This gives each its environment:
//
// - an Organization that is not in production yet: the one it is in (it sees everything anyway);
// - one in production: `ecf` from the day an operator moved it there (the platform audit trail
//   says when), `certecf` for what it received before. Without that record, they stay `ecf`,
//   which is what they were treated as until now.
//
// Dry run by default. Safe to run again: it only touches documents that have no environment.
//
//   npm run received:backfill-environment              (dry run)
//   npm run received:backfill-environment -- --apply   (writes)
import { parseArgs } from 'node:util';
import type { ObjectId } from 'mongodb';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { Organization } from '../src/modules/organizations/organization.model';
import { PlatformAuditEvent } from '../src/modules/platform/platformAuditEvent.model';
import { ReceivedDocument } from '../src/modules/receiving/receivedDocument.model';

const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false } } });

const env = loadEnv();
await connectMongo(env.MONGODB_URI, createLogger('warn'));
try {
  const organizationIds = (await ReceivedDocument.collection.distinct('organizationId', {
    environment: { $exists: false },
  })) as ObjectId[];
  let documents = 0;
  for (const organizationId of organizationIds) {
    const organization = await Organization.findById(organizationId).select('ambiente razonSocial');
    if (!organization) continue;
    const filter = { organizationId, environment: { $exists: false } };

    if (organization.ambiente !== 'ecf') {
      const count = await ReceivedDocument.collection.countDocuments(filter);
      documents += count;
      console.log(`${organization.razonSocial}: ${count} → ${organization.ambiente}`);
      if (values.apply) {
        await ReceivedDocument.collection.updateMany(filter, {
          $set: { environment: organization.ambiente },
        });
      }
      continue;
    }

    const moved = await PlatformAuditEvent.findOne({
      organizationId,
      action: 'organization.update',
      'details.ambiente.to': 'ecf',
    }).sort({ createdAt: -1 });
    const since = moved?.createdAt;
    const before = since ? { ...filter, receivedAt: { $lt: since } } : null;
    const [testCount, realCount] = await Promise.all([
      before ? ReceivedDocument.collection.countDocuments(before) : 0,
      ReceivedDocument.collection.countDocuments(
        since ? { ...filter, receivedAt: { $gte: since } } : filter,
      ),
    ]);
    documents += testCount + realCount;
    console.log(
      `${organization.razonSocial}: ${testCount} → certecf, ${realCount} → ecf` +
        (since ? ` (in production since ${since.toISOString()})` : ' (no record of when)'),
    );
    if (values.apply) {
      if (before) {
        await ReceivedDocument.collection.updateMany(before, { $set: { environment: 'certecf' } });
      }
      await ReceivedDocument.collection.updateMany(
        since ? { ...filter, receivedAt: { $gte: since } } : filter,
        { $set: { environment: 'ecf' } },
      );
    }
  }
  console.log(
    `${documents} received documents in ${organizationIds.length} Organizations` +
      (values.apply ? ' updated.' : ' would be updated. Run again with --apply to write.'),
  );
} finally {
  await disconnectMongo();
}
