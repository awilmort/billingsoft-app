import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { adminHeaders, buildTestApp } from '../../../test/app';
import { useTestDatabase } from '../../../test/database';
import { createOperator } from '../../../test/fixtures';
import {
  bootstrapFirstOperator,
  BootstrapDisabledError,
  bootstrapIsAvailable,
  type FirstOperator,
} from './platformBootstrap';
import { PlatformAuditEvent } from './platformAuditEvent.model';
import { PlatformUser } from './platformUser.model';

useTestDatabase();

const logger = pino({ level: 'silent' });

const firstOperator = (email = 'ops@billingsoft.net'): FirstOperator => ({
  email,
  name: 'Primera Operadora',
  password: 'a generated password, long and random',
});

describe('bootstrapFirstOperator', () => {
  it('creates the first operator with a hashed password, two-step verification off', async () => {
    const operator = firstOperator();

    await bootstrapFirstOperator(operator, logger);

    const stored = await PlatformUser.findOne().select('+passwordHash +totpSecret');
    expect(stored).toMatchObject({ email: operator.email, isBootstrap: true, isActive: true });
    expect(stored!.passwordHash).toMatch(/^\$argon2id\$/);
    expect(stored!.totpEnabledAt).toBeNull();
    expect(stored!.totpSecret).toBeNull();
    expect(await PlatformAuditEvent.countDocuments({ action: 'platform.bootstrap' })).toBe(1);
  });

  it('creates an operator who can sign in to the admin console with the password', async () => {
    const operator = firstOperator();
    await bootstrapFirstOperator(operator, logger);
    const { app } = buildTestApp();

    const res = await request(app)
      .post('/api/platform/auth/login')
      .set(adminHeaders)
      .send({ email: operator.email, password: operator.password });

    expect(res.status).toBe(204);
  });

  it('disables itself once it has run', async () => {
    await bootstrapFirstOperator(firstOperator(), logger);

    expect(await bootstrapIsAvailable()).toBe(false);
    await expect(
      bootstrapFirstOperator(firstOperator('otra@billingsoft.net'), logger),
    ).rejects.toBeInstanceOf(BootstrapDisabledError);
    expect(await PlatformUser.countDocuments()).toBe(1);
  });

  it('refuses to run once any operator exists, however it was created', async () => {
    await createOperator();

    await expect(
      bootstrapFirstOperator(firstOperator('otra@billingsoft.net'), logger),
    ).rejects.toBeInstanceOf(BootstrapDisabledError);
  });

  it('creates exactly one operator when run twice at once', async () => {
    const results = await Promise.allSettled([
      bootstrapFirstOperator(firstOperator('una@billingsoft.net'), logger),
      bootstrapFirstOperator(firstOperator('otra@billingsoft.net'), logger),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const [rejected] = results.filter((result) => result.status === 'rejected');
    expect(rejected?.reason).toBeInstanceOf(BootstrapDisabledError);
    expect(await PlatformUser.countDocuments()).toBe(1);
  });
});
