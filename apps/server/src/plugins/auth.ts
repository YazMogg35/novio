import type { FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { AppContext } from '../context';
import { forbidden, unauthorized } from '../lib/errors';

export interface RequestAuth {
  userId: string;
  sessionId: string;
  role: 'admin' | 'member';
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: RequestAuth | null;
  }
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireAdmin: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

/** Redis key marking a session as revoked until its last access token expires. */
export const revokedKey = (sessionId: string) => `revoked-session:${sessionId}`;

export async function markSessionsRevoked(ctx: AppContext, sessionIds: string[]) {
  if (sessionIds.length === 0) return;
  const pipeline = ctx.redis.pipeline();
  for (const id of sessionIds)
    pipeline.set(revokedKey(id), '1', 'EX', ctx.config.ACCESS_TOKEN_TTL + 60);
  await pipeline.exec();
}

export const authPlugin = fp<{ ctx: AppContext }>(async (app, { ctx }) => {
  app.decorateRequest('auth', null);

  app.decorate('authenticate', async (req: FastifyRequest) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthorized();
    try {
      const claims = await ctx.tokens.verifyAccess(header.slice(7));
      if (await ctx.redis.exists(revokedKey(claims.sessionId))) throw new Error('revoked');
      req.auth = claims;
    } catch {
      throw unauthorized('Session expirée ou invalide', 'INVALID_TOKEN');
    }
  });

  app.decorate('requireAdmin', async (req: FastifyRequest, reply: FastifyReply) => {
    await app.authenticate(req, reply);
    if (req.auth?.role !== 'admin') throw forbidden('Réservé aux administrateurs');
  });
});

export function requireAuth(req: FastifyRequest): RequestAuth {
  if (!req.auth) throw unauthorized();
  return req.auth;
}
