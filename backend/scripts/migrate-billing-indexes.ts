// One-off, idempotent: the card-billing work changed the unique rule of `billingcharges` from "one
// current charge per Organization per month" to "one current MONTHLY charge per Organization per
// month", so a card subscription charge and a pack charge can share a month. MongoDB never changes
// an existing index, so a database created before keeps the old rule (a pack paid in the month of a
// subscription then fails with E11000). Run it once on every database, before turning on HandyPay:
//
//   npm run billing:migrate-indexes
//
// It marks the older charges `kind: 'monthly'` (what they are; they were stored without it), drops
// the old index only if it is the old one, and builds the current ones.
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { BillingCharge } from '../src/modules/billing/billingCharge.model';

const env = loadEnv();
const logger = createLogger('warn');
await connectMongo(env.MONGODB_URI, logger);
try {
  const marked = await BillingCharge.collection.updateMany(
    { kind: { $exists: false } },
    { $set: { kind: 'monthly' } },
  );
  console.log(`Charges marked as monthly: ${marked.modifiedCount}`);

  const indexes = await BillingCharge.collection.indexes();
  const old = indexes.find(
    (index) =>
      index.name === 'organizationId_1_period_1' &&
      !(index.partialFilterExpression && 'kind' in index.partialFilterExpression),
  );
  if (old) {
    await BillingCharge.collection.dropIndex('organizationId_1_period_1');
    console.log('Dropped the old organizationId_1_period_1 index.');
  } else {
    console.log('organizationId_1_period_1 is already the current rule.');
  }
  await BillingCharge.createIndexes();
  console.log('Indexes are current.');
} finally {
  await disconnectMongo();
}
