// One-off, before card billing is switched on in production: the Organizations BillingSoft was
// already charging a month in arrears would stop being charged (card billing takes over every
// Organization on Esencial, Pro or Max that is not billed by hand), and once blocking is on they
// would be locked. This marks them as billed by hand, which keeps their monthly charge exactly as it
// was. Organizations on a running trial are left alone: they subscribe by card when it ends.
//
// Dry run by default: it lists what it would change and writes nothing. Safe to run again.
//
//   npm run billing:mark-existing-manual                          (dry run)
//   npm run billing:mark-existing-manual -- --apply               (writes)
//   npm run billing:mark-existing-manual -- --apply --include-unbilled
//   npm run billing:mark-existing-manual -- --apply --except 131000301,131000302
//
// `--include-unbilled` also marks the ones with no charge history and no trial (old tests, internal
// ones): list them first and decide. `--except` leaves the given RNCs untouched: the Organization you
// will use to try a real subscription must not be marked.
import { parseArgs } from 'node:util';
import { Types } from 'mongoose';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { findLegacyCustomers } from '../src/modules/billing/legacyCustomers';
import { Organization } from '../src/modules/organizations/organization.model';

const { values } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    'include-unbilled': { type: 'boolean', default: false },
    except: { type: 'string', default: '' },
  },
});
const except = new Set(
  values.except
    .split(',')
    .map((rnc) => rnc.trim())
    .filter(Boolean),
);

const env = loadEnv();
await connectMongo(env.MONGODB_URI, createLogger('warn'));
try {
  const issuer = env.DGII_DIRECTORY_RNC
    ? await Organization.findOne({ rnc: env.DGII_DIRECTORY_RNC }).select('_id')
    : null;
  if (!issuer) {
    console.warn(
      'No Organization has the RNC in DGII_DIRECTORY_RNC: BillingSoft’s own Organization is not excluded. Set it first.',
    );
  }
  const found = await findLegacyCustomers(issuer ? String(issuer._id) : null, new Date());
  const show = (title: string, rows: typeof found.paying) => {
    console.log(`\n${title} (${rows.length})`);
    for (const row of rows) {
      console.log(
        `  ${row.rnc}  ${row.plan.padEnd(9)} ${row.razonSocial}${except.has(row.rnc) ? '   [excepted]' : ''}`,
      );
    }
  };
  show('Billed monthly before: will be marked as billed by hand', found.paying);
  show('On a running trial: left alone, they subscribe by card', found.trial);
  show(
    values['include-unbilled']
      ? 'Never billed, no trial: will be marked (--include-unbilled)'
      : 'Never billed, no trial: left alone unless you pass --include-unbilled',
    found.unbilled,
  );

  const targets = [...found.paying, ...(values['include-unbilled'] ? found.unbilled : [])].filter(
    (row) => !except.has(row.rnc),
  );
  if (!values.apply) {
    console.log(`\nDry run: ${targets.length} would be marked. Pass --apply to write.`);
  } else {
    const result = await Organization.collection.updateMany(
      { _id: { $in: targets.map((row) => new Types.ObjectId(row.id)) } },
      { $set: { 'billing.manual': true } },
    );
    console.log(`\nMarked as billed by hand: ${result.modifiedCount}`);
  }
} finally {
  await disconnectMongo();
}
