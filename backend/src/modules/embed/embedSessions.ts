import {
  EMBED_PAGE_PATH,
  type EmbedComponent,
  type EmbedSessionResponse,
  type EmbedTokenResponse,
  type EmbedUser,
  type ExchangeEmbedSessionRequest,
  type NewEmbedSession,
} from '@billingsoft/shared';
import type { HydratedDocument, Types } from 'mongoose';
import { AppError } from '../../lib/errors';
import { generateToken, hashToken } from '../../lib/token';
import { customerOf } from '../../tenancy/organizationResolution';
import { currentOrganizationId } from '../../tenancy/tenantContext';
import { ApiClient, type ApiClientAttributes } from '../apiClients/apiClient.model';
import { includesApiAccess } from '../organizations/apiAccess';
import { Organization } from '../organizations/organization.model';
import { EmbedSession, type EmbedSessionAttributes } from './embedSession.model';

/** The one-time secret in a session's URL works this long, once. */
export const EXCHANGE_TTL_MS = 10 * 60_000;
/** The token stops working after this long without being used… */
export const TOKEN_IDLE_MS = 30 * 60_000;
/** …and, however busy, this long after it was issued: a new session is asked for then. */
export const TOKEN_MAX_MS = 8 * 60 * 60_000;
/** The token's idle time is pushed back at most this often: not on every request. */
const TOUCH_GRANULARITY_MS = 60_000;

/** Who a request authenticated by an embed token acts as. */
export interface EmbedPrincipal {
  sessionId: Types.ObjectId;
  organizationId: Types.ObjectId;
  /** The API key that created the session: what the component's actions are recorded under. */
  apiClientId: Types.ObjectId;
  components: readonly EmbedComponent[];
  user?: EmbedUser;
}

const sessionEnded = () =>
  new AppError(401, 'UNAUTHENTICATED', 'La sesión terminó. Vuelva a abrir esta página.');

export interface EmbedSessionsDependencies {
  /** The dashboard's origin: where the component's page is served. */
  appOrigin: string;
  now: () => Date;
}

/**
 * Sessions of the embeddable certification component (BILLINGSOFT_ARCHITECTURE.md §6.5):
 * `create` (the software's server, with its API key) → the browser opens the session's URL →
 * `exchange` trades the one-time secret in its fragment for a token → `authenticate` resolves that
 * token on every request of the component. The secret works once and briefly; the token only while
 * it is used, and for a few hours at most. Both are stored as hashes.
 */
export function createEmbedSessions({ appOrigin, now }: EmbedSessionsDependencies) {
  /** Whether the key that created `session` may still act for its Organization. */
  async function keyStillActsFor(session: HydratedDocument<EmbedSessionAttributes>) {
    const client = await ApiClient.findOne({ _id: session.apiClientId, isActive: true });
    const keyOrganization =
      client && (await Organization.findOne({ _id: client.organizationId, isActive: true }));
    if (!client || !keyOrganization || !includesApiAccess(keyOrganization)) throw sessionEnded();
    if (session.organizationId.equals(client.organizationId)) return;
    try {
      await customerOf(client.organizationId, String(session.organizationId));
    } catch {
      throw sessionEnded();
    }
  }

  return {
    /**
     * A session for the current Organization, created by `apiClient`: its URL, which the person's
     * browser opens (in a frame of `origin`, or on its own).
     */
    async create(
      request: NewEmbedSession,
      apiClient: HydratedDocument<ApiClientAttributes>,
    ): Promise<EmbedSessionResponse> {
      const secret = generateToken();
      const expiresAt = new Date(now().getTime() + EXCHANGE_TTL_MS);
      await EmbedSession.create({
        organizationId: currentOrganizationId('Creating an embed session'),
        apiClientId: apiClient._id,
        secretHash: hashToken(secret),
        origin: request.origin,
        returnUrl: request.returnUrl,
        components: request.components,
        accentColor: request.accentColor,
        user: request.user,
        exchangeExpiresAt: expiresAt,
        purgeAt: expiresAt,
      });
      const url = new URL(EMBED_PAGE_PATH, appOrigin);
      url.searchParams.set('lang', request.locale);
      if (request.origin) url.searchParams.set('origin', request.origin);
      // In the fragment: it never reaches a server's log, nor a Referer header.
      url.hash = secret;
      return { url: url.toString(), expiresAt: expiresAt.toISOString() };
    },

    /**
     * Trades a session's one-time secret for its token. Refused, without using the secret up, from
     * any page but the session's `origin`.
     */
    async exchange({ secret, origin }: ExchangeEmbedSessionRequest): Promise<EmbedTokenResponse> {
      const at = now();
      const session = await EmbedSession.findOne({ secretHash: hashToken(secret) });
      if (!session || session.exchangedAt || session.exchangeExpiresAt <= at) {
        throw new AppError(401, 'UNAUTHENTICATED', 'El enlace no es válido o ya fue usado.');
      }
      if ((session.origin ?? undefined) !== origin) {
        throw new AppError(403, 'FORBIDDEN', 'Esta página no puede abrirse desde este sitio.');
      }
      const token = generateToken();
      const lastsUntil = new Date(at.getTime() + TOKEN_MAX_MS);
      const expiresAt = new Date(at.getTime() + TOKEN_IDLE_MS);
      // Claimed atomically: two requests with the same secret cannot both get a token.
      const claimed = await EmbedSession.findOneAndUpdate(
        { _id: session._id, exchangedAt: { $exists: false } },
        {
          $set: {
            exchangedAt: at,
            tokenHash: hashToken(token),
            tokenExpiresAt: expiresAt,
            tokenLastsUntil: lastsUntil,
            purgeAt: lastsUntil,
          },
        },
      );
      if (!claimed)
        throw new AppError(401, 'UNAUTHENTICATED', 'El enlace no es válido o ya fue usado.');
      return {
        token,
        expiresAt: expiresAt.toISOString(),
        components: session.components,
        accentColor: session.accentColor ?? undefined,
        returnUrl: session.returnUrl ?? undefined,
      };
    },

    /** Who `token` acts as, or 401 when it is unknown, idle too long, past its life or its key's. */
    async authenticate(token: string): Promise<EmbedPrincipal> {
      const at = now();
      const session = await EmbedSession.findOne({ tokenHash: hashToken(token) });
      if (!session?.tokenExpiresAt || session.tokenExpiresAt <= at) throw sessionEnded();
      await keyStillActsFor(session);
      if (
        !session.tokenTouchedAt ||
        at.getTime() - session.tokenTouchedAt.getTime() > TOUCH_GRANULARITY_MS
      ) {
        const idleUntil = new Date(at.getTime() + TOKEN_IDLE_MS);
        await EmbedSession.updateOne(
          { _id: session._id },
          {
            $set: {
              tokenExpiresAt:
                idleUntil < session.tokenLastsUntil! ? idleUntil : session.tokenLastsUntil,
              tokenTouchedAt: at,
            },
          },
        );
      }
      return {
        sessionId: session._id,
        organizationId: session.organizationId,
        apiClientId: session.apiClientId,
        components: session.components,
        ...(session.user && {
          user: {
            name: session.user.name,
            role: session.user.role,
            ...(session.user.email && { email: session.user.email }),
          },
        }),
      };
    },
  };
}

export type EmbedSessions = ReturnType<typeof createEmbedSessions>;
