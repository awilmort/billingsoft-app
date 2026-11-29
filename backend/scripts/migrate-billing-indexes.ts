// One-off, idempotent: charges are now made a cycle at a time (`subjectId`, `anchorAt`,
// `cycleIndex`), and the unique rule of `billingcharges` says so. MongoDB never changes an existing
// index, so a database created before keeps the old rule, "one current charge per Organization per
// month" (`organizationId_1_period_1`), which would refuse a partner's second customer charged in
// the same month. Run it once on every database that has it, before turning on billing:
//
//   npm run billing:migrate-indexes
//
// It drops the old index if it is there and builds the current ones.
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { BillingCharge } from '../src/modules/billing/billingCharge.model';

const env = loadEnv();
const logger = createLogger('warn');
await connectMongo(env.MONGODB_URI, logger);
try {
  const indexes = await BillingCharge.collection.indexes();
  if (indexes.some((index) => index.name === 'organizationId_1_period_1')) {
    await BillingCharge.collection.dropIndex('organizationId_1_period_1');
    console.log('Dropped the old organizationId_1_period_1 index.');
  } else {
    console.log('There is no old organizationId_1_period_1 index.');
  }
  await BillingCharge.createIndexes();
  console.log('Indexes are current.');
} finally {
  await disconnectMongo();
}
