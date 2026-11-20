// One-off: users created before `emailCanonical` existed have none. This computes it for each, so
// one mailbox can no longer hold several accounts through aliases (a+1@gmail.com, a.b@gmail.com…).
//
// Two existing accounts may already share a mailbox: the older one keeps the claim, and the later
// ones are listed and left without a canonical email (they keep working; nobody is merged or
// removed). The unique index only covers accounts that have one.
//
// Dry run by default. Safe to run again.
//
//   npm run users:backfill-email-canonical              (dry run)
//   npm run users:backfill-email-canonical -- --apply   (writes)
import { parseArgs } from 'node:util';
import { canonicalEmail } from '@billingsoft/shared';
import type { AnyBulkWriteOperation, ObjectId } from 'mongodb';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { User } from '../src/modules/users/user.model';

const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false } } });

const env = loadEnv();
await connectMongo(env.MONGODB_URI, createLogger('warn'));
try {
  const { collection } = User;
  const users = await collection
    .find({})
    .project<{ _id: ObjectId; email: string; emailCanonical?: string; createdAt: Date }>({
      email: 1,
      emailCanonical: 1,
      createdAt: 1,
    })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();

  const owners = new Map<string, string>();
  for (const user of users) {
    if (user.emailCanonical) owners.set(user.emailCanonical, user.email);
  }

  let toSet = 0;
  const clashes: string[] = [];
  const writes: AnyBulkWriteOperation[] = [];
  for (const user of users) {
    if (user.emailCanonical) continue;
    const canonical = canonicalEmail(user.email);
    const owner = owners.get(canonical);
    if (owner && owner !== user.email) {
      clashes.push(`${user.email} shares a mailbox with ${owner}`);
      continue;
    }
    owners.set(canonical, user.email);
    toSet += 1;
    writes.push({
      updateOne: { filter: { _id: user._id }, update: { $set: { emailCanonical: canonical } } },
    });
  }

  console.log(`${users.length} users; ${toSet} need a canonical email.`);
  for (const clash of clashes) console.log(`  clash (left as is): ${clash}`);
  if (!values.apply) {
    console.log('Dry run: nothing written. Run again with --apply.');
  } else if (writes.length > 0) {
    await collection.bulkWrite(writes);
    console.log('Done.');
  }
} finally {
  await disconnectMongo();
}
