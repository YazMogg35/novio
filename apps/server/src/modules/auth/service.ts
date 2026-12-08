import { and, eq, gt, isNull } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { sessions, users } from '@novio/db';
import type { AuthTokensResponse, DeviceInfo } from '@novio/shared';
import type { AppContext } from '../../context';
import { safeEqual, sha256 } from '../../lib/crypto';
import { tooManyRequests } from '../../lib/errors';
import { formatRefreshToken, newRefreshSecret, parseRefreshToken } from '../../lib/tokens';
import { markSessionsRevoked } from '../../plugins/auth';
import { toUserDto, type UserRow } from '../users';

export const REFRESH_COOKIE = 'novio_refresh';
/** A rotated refresh token is still accepted for this long (parallel tabs refreshing at once). */
export const REFRESH_GRACE_MS = 30_000;

export const defaultDevice: DeviceInfo = { name: 'Navigateur', type: 'web' };

export async function issueSession(
  ctx: AppContext,
  user: UserRow,
  device: DeviceInfo,
  req: FastifyRequest,
): Promise<{ accessToken: string; refreshToken: string; sessionId: string }> {
  const { secret, hash } = newRefreshSecret();
  const [session] = await ctx.db
    .insert(sessions)
    .values({
      userId: user.id,
      deviceName: device.name,
      deviceType: device.type,
      userAgent: req.headers['user-agent']?.slice(0, 500) ?? null,
      ip: req.ip,
      refreshHash: hash,
      expiresAt: refreshExpiry(ctx),
    })
    .returning({ id: sessions.id });
  const accessToken = await ctx.tokens.signAccess({
    userId: user.id,
    sessionId: session!.id,
    role: user.instanceRole,
    mcp: device.type === 'mcp',
  });
  return {
    accessToken,
    refreshToken: formatRefreshToken(session!.id, secret),
    sessionId: session!.id,
  };
}

export const refreshExpiry = (ctx: AppContext) =>
  new Date(Date.now() + ctx.config.REFRESH_TOKEN_TTL_DAYS * 86_400_000);

export function setRefreshCookie(ctx: AppContext, reply: FastifyReply, token: string) {
  reply.setCookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: ctx.config.secureCookies,
    sameSite: 'strict',
    path: '/api/auth',
    maxAge: ctx.config.REFRESH_TOKEN_TTL_DAYS * 86_400,
  });
}

export function clearRefreshCookie(ctx: AppContext, reply: FastifyReply) {
  reply.clearCookie(REFRESH_COOKIE, {
    path: '/api/auth',
    httpOnly: true,
    secure: ctx.config.secureCookies,
    sameSite: 'strict',
  });
}

/** Web clients get the refresh token as an httpOnly cookie; native clients in the body. */
export function authResponse(
  ctx: AppContext,
  reply: FastifyReply,
  user: UserRow,
  device: DeviceInfo,
  tokens: { accessToken: string; refreshToken?: string },
): AuthTokensResponse {
  const body: AuthTokensResponse = {
    accessToken: tokens.accessToken,
    expiresIn: ctx.config.ACCESS_TOKEN_TTL,
    user: toUserDto(user),
  };
  if (tokens.refreshToken) {
    if (device.type === 'web') setRefreshCookie(ctx, reply, tokens.refreshToken);
    else body.refreshToken = tokens.refreshToken;
  }
  return body;
}

export async function findUserByEmail(ctx: AppContext, email: string) {
  const [user] = await ctx.db.select().from(users).where(eq(users.email, email));
  return user;
}

export async function activeSessionIds(ctx: AppContext, userId: string) {
  const rows = await ctx.db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, new Date()),
      ),
    );
  return rows.map((r) => r.id);
}

// ------------------------------------------------------------------ brute-force protection

const failKey = (email: string) => `login-fail:${sha256(email.toLowerCase())}`;

export async function assertNotLocked(ctx: AppContext, email: string) {
  const count = Number((await ctx.redis.get(failKey(email))) ?? 0);
  if (count >= ctx.config.LOGIN_MAX_FAILURES) {
    throw tooManyRequests(
      `Trop de tentatives. Réessayez dans ${ctx.config.LOGIN_LOCK_MINUTES} minutes.`,
      'ACCOUNT_LOCKED',
    );
  }
}

export async function recordFailure(ctx: AppContext, email: string) {
  const key = failKey(email);
  const count = await ctx.redis.incr(key);
  if (count === 1) await ctx.redis.expire(key, ctx.config.LOGIN_LOCK_MINUTES * 60);
}

export const clearFailures = (ctx: AppContext, email: string) => ctx.redis.del(failKey(email));

type SessionRow = typeof sessions.$inferSelect;

/**
 * Exchanges a refresh token for a new access token, rotating the refresh token (web, native apps
 * and OAuth clients of the MCP endpoint). A rotated token stays valid for REFRESH_GRACE_MS
 * (parallel refreshes, no new refresh token then); an older one revokes the whole session.
 */
export async function refreshSession(
  ctx: AppContext,
  raw: string | undefined,
  req: FastifyRequest,
): Promise<
  | { ok: true; user: UserRow; session: SessionRow; accessToken: string; refreshToken?: string }
  | { ok: false; code: string; message: string }
> {
  const fail = (message = 'Session expirée', code = 'INVALID_REFRESH') =>
    ({ ok: false, code, message }) as const;
  const parsed = raw ? parseRefreshToken(raw) : null;
  if (!parsed) return fail();

  const [session] = await ctx.db.select().from(sessions).where(eq(sessions.id, parsed.sessionId));
  if (!session || session.revokedAt || session.expiresAt < new Date()) return fail();
  const [user] = await ctx.db.select().from(users).where(eq(users.id, session.userId));
  if (!user || user.disabledAt) return fail();

  const hash = sha256(parsed.secret);
  const accessToken = await ctx.tokens.signAccess({
    userId: user.id,
    sessionId: session.id,
    role: user.instanceRole,
    mcp: session.deviceType === 'mcp',
  });

  if (safeEqual(hash, session.refreshHash)) {
    const next = newRefreshSecret();
    const rotated = await ctx.db
      .update(sessions)
      .set({
        refreshHash: next.hash,
        prevRefreshHash: hash,
        refreshRotatedAt: new Date(),
        lastUsedAt: new Date(),
        ip: req.ip,
        expiresAt: refreshExpiry(ctx),
      })
      .where(and(eq(sessions.id, session.id), eq(sessions.refreshHash, hash)))
      .returning({ id: sessions.id });
    if (rotated.length === 1) {
      return {
        ok: true,
        user,
        session,
        accessToken,
        refreshToken: formatRefreshToken(session.id, next.secret),
      };
    }
    // Lost a race with a parallel refresh: fall through to the grace-period check.
    const [fresh] = await ctx.db.select().from(sessions).where(eq(sessions.id, session.id));
    if (fresh) Object.assign(session, fresh);
  }

  if (session.prevRefreshHash && safeEqual(hash, session.prevRefreshHash)) {
    const rotatedAt = session.refreshRotatedAt?.getTime() ?? 0;
    if (Date.now() - rotatedAt <= REFRESH_GRACE_MS) {
      // Parallel request: the client already holds (or is receiving) the newer token.
      return { ok: true, user, session, accessToken };
    }
    // An old token was replayed: assume theft and kill the whole session.
    await ctx.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, session.id));
    await markSessionsRevoked(ctx, [session.id]);
    req.log.warn({ sessionId: session.id }, 'refresh token reuse detected, session revoked');
    return fail('Session révoquée par sécurité, reconnectez-vous', 'TOKEN_REUSE');
  }
  return fail();
}
