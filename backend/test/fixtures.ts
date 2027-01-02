import type { DgiiEnvironment } from '@billingsoft/shared';
import type { Types } from 'mongoose';
import { hashPassword } from '../src/lib/password';
import type { TwoFactorModel } from '../src/modules/auth/twoFactor';
import { createSecretBox } from '../src/lib/secretBox';
import { generateTotpSecret } from '../src/lib/totp';
import { OrganizationMembership } from '../src/modules/memberships/membership.model';
import { Organization } from '../src/modules/organizations/organization.model';
import { PlatformUser } from '../src/modules/platform/platformUser.model';
import { Role } from '../src/modules/roles/role.model';
import { User } from '../src/modules/users/user.model';
import { runWithTenant } from '../src/tenancy/tenantContext';
import type { CertificateCustody } from '../src/modules/certificates/certificateCustody';
import { TEST_TOTP_KEY } from './app';
import { createTestP12, TEST_P12_PASSWORD, type TestP12 } from './certificates';
import type { FakeDgii } from './fakeDgii';
import { userActor } from '../src/lib/actor';

/** Test data builders: the minimum each test needs, nothing else. */

export const PASSWORD = 'una contraseña larga y segura';

export async function createUser(email: string, name = 'Ana'): Promise<Types.ObjectId> {
  const user = await User.create({ email, name, passwordHash: await hashPassword(PASSWORD) });
  return user._id;
}

export const ORGANIZATION_ADDRESS = 'Av. Winston Churchill 1099, Santo Domingo';

export async function createOrganization(
  rnc: string,
  razonSocial = `Empresa ${rnc}`,
  attributes: { ambiente?: DgiiEnvironment; partnerId?: Types.ObjectId } = {},
) {
  return (
    await Organization.create({
      razonSocial,
      rnc,
      plan: 'custom',
      address: ORGANIZATION_ADDRESS,
      ...attributes,
    })
  )._id;
}

/** A role of `organizationId`, created in that Organization's tenant context. */
export async function createRole(
  organizationId: Types.ObjectId,
  name: string,
  permissions: string[],
): Promise<Types.ObjectId> {
  const role = await runWithTenant(organizationId, () => Role.create({ name, permissions }));
  return role._id;
}

export async function addMembership(
  userId: Types.ObjectId,
  organizationId: Types.ObjectId,
  roleId: Types.ObjectId,
  { isOrgOwner = false } = {},
) {
  return OrganizationMembership.create({ userId, organizationId, roleId, isOrgOwner });
}

/** A platform operator with `PASSWORD`, without two-step verification. */
export async function createOperator(email = 'ops@billingsoft.net'): Promise<Types.ObjectId> {
  const operator = await PlatformUser.create({
    email,
    name: 'Operadora',
    passwordHash: await hashPassword(PASSWORD),
  });
  return operator._id;
}

/**
 * Turns on two-step verification for an account directly, as a confirmed enrollment leaves it;
 * returns the TOTP secret, to compute codes with.
 */
export async function enableTotp(
  model: TwoFactorModel,
  accountId: Types.ObjectId,
): Promise<string> {
  const secret = generateTotpSecret();
  await model.updateOne(
    { _id: accountId },
    {
      $set: {
        totpSecret: createSecretBox(TEST_TOTP_KEY).encrypt(secret),
        totpEnabledAt: new Date('2026-01-01'),
      },
    },
  );
  return secret;
}

/**
 * An Organization with its own certificate, uploaded through `custody` and registered with `dgii`
 * for its RNC, as a taxpayer authorized to sign for it would be.
 */
export async function createIssuer(
  custody: CertificateCustody,
  dgii: FakeDgii,
  rnc: string,
): Promise<{ organizationId: Types.ObjectId; certificate: TestP12 }> {
  const organizationId = await createOrganization(rnc);
  const certificate = createTestP12({ keyName: rnc });
  const uploadedBy = await createUser(`admin@${rnc}.example.com`);
  await runWithTenant(organizationId, () =>
    custody.upload({
      p12: certificate.p12,
      password: TEST_P12_PASSWORD,
      uploadedBy: userActor(uploadedBy),
    }),
  );
  dgii.register(certificate.certificateDer, rnc);
  return { organizationId, certificate };
}
