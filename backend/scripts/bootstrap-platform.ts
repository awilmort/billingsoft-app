// One-time: creates the first platform operator (admin console). Refuses once any operator exists.
// There is no default credential: the password is generated here and shown once. Two-step
// verification (an authenticator app) can be turned on afterwards, from the console's Security page.
//
//   Locally:     npm run platform:bootstrap -- --email ops@billingsoft.net --name "Nombre"
//   On Render:   node dist/bootstrap-platform.js --email ops@billingsoft.net --name "Nombre"
import { parseArgs } from 'node:util';
import { emailSchema } from '@billingsoft/shared';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { generateToken } from '../src/lib/token';
import {
  bootstrapFirstOperator,
  BootstrapDisabledError,
} from '../src/modules/platform/platformBootstrap';

const env = loadEnv();
const { values } = parseArgs({ options: { email: { type: 'string' }, name: { type: 'string' } } });
const email = emailSchema.safeParse(values.email);
const name = values.name?.trim();
if (!email.success || !name) {
  console.error('Usage: platform:bootstrap -- --email <email> --name <name>');
  process.exit(1);
}

const logger = createLogger('warn');
await connectMongo(env.MONGODB_URI, logger);
try {
  const password = generateToken();
  await bootstrapFirstOperator({ email: email.data, name, password }, logger);
  console.log(`\nCreated ${email.data}. Its password is shown only this once:\n\n   ${password}\n`);
  console.log(
    `Sign in at ${env.ADMIN_ORIGIN}/login, and turn on two-step verification under Security.`,
  );
  console.log('The bootstrap is now disabled.');
} catch (err) {
  if (!(err instanceof BootstrapDisabledError)) throw err;
  console.error('Refusing to run: a platform operator already exists (the bootstrap is one-time).');
  process.exitCode = 1;
} finally {
  await disconnectMongo();
}
