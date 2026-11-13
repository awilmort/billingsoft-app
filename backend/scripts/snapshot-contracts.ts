// One-off: gives every Organization that predates contracts the one it is charged under: the
// price its plan costs today, from the day it was created. Run it before an operator edits a price
// for the first time: an Organization without a contract is charged the list price of the day, so a
// price rise would reach it.
//
// Dry run by default: it lists what it would change and writes nothing. Safe to run again.
//
//   npm run plans:snapshot-contracts              (dry run)
//   npm run plans:snapshot-contracts -- --apply   (writes)
//
// Custom plans have no price to contract, and are skipped.
import { parseArgs } from 'node:util';
import { pricedPlanOf } from '@billingsoft/shared';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { currentPrices } from '../src/modules/billing/planPrices';
import { Organization } from '../src/modules/organizations/organization.model';

const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false } } });

const env = loadEnv();
await connectMongo(env.MONGODB_URI, createLogger('warn'));
try {
  const prices = await currentPrices();
  const organizations = await Organization.find({ contract: null, plan: { $ne: 'custom' } })
    .select('razonSocial rnc plan createdAt')
    .sort({ createdAt: 1 });

  if (organizations.length === 0) {
    console.log('Every Organization with a priced plan already has a contract. Nothing to do.');
  } else {
    console.log(`${organizations.length} Organization(s) without a contract:\n`);
    for (const organization of organizations) {
      const plan = pricedPlanOf(organization.plan);
      console.log(
        `  ${organization.rnc}  ${organization.razonSocial}  (${organization.plan}: RD$${plan ? prices[plan] : '—'} a month, from ${organization.createdAt.toISOString().slice(0, 10)})`,
      );
    }
    if (!values.apply) {
      console.log(
        '\nDry run: nothing written. Run again with --apply to give them these contracts.',
      );
    } else {
      for (const organization of organizations) {
        const plan = pricedPlanOf(organization.plan)!;
        // `updateOne`, not `save`: saving would restart the term it is giving.
        await Organization.updateOne(
          { _id: organization._id, contract: null },
          { $set: { contract: { monthlyPrice: prices[plan], startedAt: organization.createdAt } } },
        );
      }
      console.log(`\nGave ${organizations.length} Organization(s) their contract.`);
    }
  }
} finally {
  await disconnectMongo();
}
