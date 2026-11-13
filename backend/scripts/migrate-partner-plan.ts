// One-off: being a partner used to be a flag an operator set (`Organization.isPartner`); it is now
// the Partner plan. This moves every Organization still carrying the flag onto that plan and removes
// the flag from every Organization that has it. Run it before the release that drops the flag is
// live: an Organization left on another plan loses what a partner can do (provisioning customers,
// acting for them) as soon as that release runs.
//
// Dry run by default: it lists what it would change and writes nothing. Safe to run again.
//
//   npm run plans:migrate-partners              (dry run)
//   npm run plans:migrate-partners -- --apply   (writes)
//
// The Partner plan carries the RD$1,500 platform fee: an operator may grant the Organization a
// discount in the platform console afterwards (up to 100%, to waive it).
import { parseArgs } from 'node:util';
import { PARTNER_PLAN_ID } from '@billingsoft/shared';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { Organization } from '../src/modules/organizations/organization.model';

const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false } } });

const env = loadEnv();
await connectMongo(env.MONGODB_URI, createLogger('warn'));
try {
  // The flag is no longer in the schema, so read the collection as it is stored.
  const { collection } = Organization;
  const partners = await collection
    .find({ isPartner: true })
    .project<{ rnc: string; razonSocial: string; plan: string }>({
      rnc: 1,
      razonSocial: 1,
      plan: 1,
    })
    .sort({ createdAt: 1 })
    .toArray();
  const flagged = await collection.countDocuments({ isPartner: { $exists: true } });

  if (flagged === 0) {
    console.log('No Organization carries the partner flag any more. Nothing to do.');
  } else {
    console.log(`${partners.length} Organization(s) flagged as partners:\n`);
    for (const partner of partners) {
      console.log(`  ${partner.rnc}  ${partner.razonSocial}  (plan: "${partner.plan}")`);
    }
    console.log(`\n${flagged} Organization(s) carry the flag, to remove.`);

    if (!values.apply) {
      console.log(
        `\nDry run: nothing written. Run again with --apply to set the partners to "${PARTNER_PLAN_ID}".`,
      );
    } else {
      const moved = await collection.updateMany(
        { isPartner: true },
        { $set: { plan: PARTNER_PLAN_ID } },
      );
      const cleaned = await collection.updateMany(
        { isPartner: { $exists: true } },
        { $unset: { isPartner: '' } },
      );
      console.log(
        `\nSet ${moved.modifiedCount} Organization(s) to "${PARTNER_PLAN_ID}"; removed the flag from ${cleaned.modifiedCount}.`,
      );
    }
  }
} finally {
  await disconnectMongo();
}
