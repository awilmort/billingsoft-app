import type { ApiKey } from '@billingsoft/shared';
import mongoose, { Types, type HydratedDocument } from 'mongoose';
import { userActor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { generateToken, hashToken } from '../../lib/token';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { recordAudit } from '../audit/audit';
import { Organization } from '../organizations/organization.model';
import { ApiClient, type ApiClientAttributes } from './apiClient.model';

/** How much of a key stays visible: `bs_test_` or `bs_live_`, and the first characters of the secret. */
const VISIBLE_SECRET_CHARS = 4;

export interface ApiKeysDependencies {
  logger: Logger;
  now: () => Date;
}

const toBody = (client: HydratedDocument<ApiClientAttributes>): ApiKey => ({
  id: String(client._id),
  name: client.name,
  prefix: client.prefix,
  createdAt: client.createdAt.toISOString(),
  lastUsedAt: client.lastUsedAt?.toISOString(),
  revokedAt: client.revokedAt?.toISOString(),
});

/**
 * Issuing and revoking the current Organization's API keys (implementation plan 11.1). A key is 256
 * random bits behind a visible prefix (`bs_test_` against `testecf`, `bs_live_` otherwise), shown
 * once and kept only as its SHA-256. Several may be active, so rotation overlaps: issue the new
 * key, switch the integration over, revoke the old one. Both actions are audited.
 */
export function createApiKeys({ logger }: ApiKeysDependencies) {
  const organizationId = () => currentOrganizationId('Managing API keys');

  return {
    async list(): Promise<ApiKey[]> {
      const clients = await ApiClient.find({ organizationId: organizationId() }).sort({
        createdAt: -1,
        _id: -1,
      });
      return clients.map(toBody);
    },

    /** Issues a key; returns it with the only copy of the secret. */
    async create(name: string, userId: Types.ObjectId): Promise<{ apiKey: ApiKey; key: string }> {
      const organization = await Organization.findById(organizationId());
      const environmentPrefix = organization?.ambiente === 'ecf' ? 'live' : 'test';
      const key = `bs_${environmentPrefix}_${generateToken()}`;
      const client = new ApiClient({
        organizationId: organizationId(),
        name,
        keyHash: hashToken(key),
        prefix: key.slice(0, `bs_${environmentPrefix}_`.length + VISIBLE_SECRET_CHARS),
        createdBy: userId,
      });
      await mongoose.connection.transaction(async (session) => {
        await client.save({ session });
        await recordAudit(
          {
            actor: userActor(userId),
            action: 'api_key.created',
            details: { id: String(client._id), name },
          },
          logger,
          session,
        );
      });
      return { apiKey: toBody(client), key };
    },

    /** Revokes a key: its next request is refused. Revoking twice changes nothing. */
    async revoke(id: string, userId: Types.ObjectId, at: Date): Promise<ApiKey> {
      const client = Types.ObjectId.isValid(id)
        ? await ApiClient.findOne({ _id: id, organizationId: organizationId() })
        : null;
      if (!client) throw new AppError(404, 'NOT_FOUND', 'Clave no encontrada.');
      if (!client.isActive) return toBody(client);
      await mongoose.connection.transaction(async (session) => {
        client.isActive = false;
        client.revokedAt = at;
        await client.save({ session });
        await recordAudit(
          {
            actor: userActor(userId),
            action: 'api_key.revoked',
            details: { id, prefix: client.prefix },
          },
          logger,
          session,
        );
      });
      return toBody(client);
    },
  };
}

export type ApiKeys = ReturnType<typeof createApiKeys>;
