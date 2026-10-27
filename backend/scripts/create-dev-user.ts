// Development only: creates (or resets the password of) a dashboard user to log in with locally.
// Real users are provisioned through the platform console (implementation plan 1.4).
//
//   npm run dev:user -- --email ana@example.com --password 'una contraseña larga' [--name Ana]
import { parseArgs } from 'node:util';
import { emailSchema, newPasswordSchema } from '@billingsoft/shared';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { hashPassword } from '../src/lib/password';
import { User } from '../src/modules/users/user.model';

const env = loadEnv();
if (env.NODE_ENV !== 'development') {
  console.error('Refusing to run: dev:user only works with NODE_ENV=development.');
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    password: { type: 'string' },
    name: { type: 'string', default: 'Usuario de prueba' },
  },
});
const email = emailSchema.safeParse(values.email);
const password = newPasswordSchema.safeParse(values.password);
if (!email.success || !password.success) {
  console.error(
    'Usage: npm run dev:user -- --email <email> --password <12+ characters> [--name <name>]',
  );
  process.exit(1);
}

const logger = createLogger('warn');
await connectMongo(env.MONGODB_URI, logger);
try {
  const passwordHash = await hashPassword(password.data);
  const existing = await User.findOne({ email: email.data });
  if (existing) {
    existing.set({ passwordHash, isActive: true, failedLoginCount: 0, lockedUntil: null });
    await existing.save();
    console.log(`Password reset for ${email.data}.`);
  } else {
    await User.create({ email: email.data, name: values.name, passwordHash });
    console.log(`Created ${email.data}. Log in at ${env.APP_ORIGIN}/login`);
  }
} finally {
  await disconnectMongo();
}
