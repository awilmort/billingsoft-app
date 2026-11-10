// One-off: gives every Organization whose `plan` predates the plan catalog (a free-text value such
// as "standard" or "partner") one of the catalog's plans. Those Organizations fail to load in the
// platform console and on the Suscripción page until they have one.
//
// Dry run by default: it lists what it would change and writes nothing.
//
//   npm run plans:migrate-legacy                         (dry run)
//   npm run plans:migrate-legacy -- --apply              (writes; every one becomes "custom")
//   npm run plans:migrate-legacy -- --apply --plan pro   (writes; every one becomes "pro")
//
// "custom" keeps today's behavior: no user or transaction limits, and API access. Choose each
// Organization's real plan afterwards in the platform console.
import { parseArgs } from 'node:util';
import { PLAN_IDS, planIdSchema } from '@billingsoft/shared';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { Organization } from '../src/modules/organizations/organization.model';

const { values } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    plan: { type: 'string', default: 'custom' },
  },
});
const plan = planIdSchema.safeParse(values.plan);
if (!plan.success) {
  console.error(`Usage: plans:migrate-legacy [-- --apply] [--plan ${PLAN_IDS.join('|')}]`);
  process.exit(1);
}

const env = loadEnv();
await connectMongo(env.MONGODB_URI, createLogger('warn'));
try {
  const legacy = await Organization.find({ plan: { $nin: PLAN_IDS } })
    .select('razonSocial rnc plan')
    .sort({ createdAt: 1 });

  if (legacy.length === 0) {
    console.log('Every Organization already has a plan from the catalog. Nothing to do.');
  } else {
    console.log(`${legacy.length} Organization(s) with a plan outside the catalog:\n`);
    for (const organization of legacy) {
      console.log(
        `  ${organization.rnc}  ${organization.razonSocial}  (plan: "${organization.plan}")`,
      );
    }
    if (!values.apply) {
      console.log(
        `\nDry run: nothing written. Run again with --apply to set them to "${plan.data}".`,
      );
    } else {
      const result = await Organization.updateMany(
        { _id: { $in: legacy.map((organization) => organization._id) } },
        { $set: { plan: plan.data } },
      );
      console.log(`\nSet ${result.modifiedCount} Organization(s) to "${plan.data}".`);
    }
  }
} finally {
  await disconnectMongo();
}
