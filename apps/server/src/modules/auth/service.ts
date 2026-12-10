import { and, eq, gt, isNull } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { sessions, users } from '@novio/db';
import type { AuthTokensResponse, DeviceInfo } from '@novio/shared';
import type { AppContext } from '../../context';
import { safeEqual, sha256 } from '../../lib/crypto';
import { badRequest, tooManyRequests } from '../../lib/errors';
import { verifyPassword } from '../../lib/password';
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

export const clearFailures = (ctx: AppContext, email: string) => ctx.redis.del(failKey(email));

/**
 * Counts an attempt BEFORE it is checked, and refuses it beyond the limit: guesses sent at the
 * same time cannot all be evaluated (a counter read first and incremented after the check lets
 * them through). `clearFailures` on success; `releaseAttempt` when the step succeeded but the
 * login is not complete yet (password accepted, second factor pending).
 */
export async function reserveAttempt(ctx: AppContext, email: string) {
  const key = failKey(email);
  const count = await ctx.redis.incr(key);
  if (count === 1) await ctx.redis.expire(key, ctx.config.LOGIN_LOCK_MINUTES * 60);
  if (count > ctx.config.LOGIN_MAX_FAILURES) {
    throw tooManyRequests(
      `Trop de tentatives. Réessayez dans ${ctx.config.LOGIN_LOCK_MINUTES} minutes.`,
      'ACCOUNT_LOCKED',
    );
  }
}

export async function releaseAttempt(ctx: AppContext, email: string) {
  const key = failKey(email);
  if ((await ctx.redis.decr(key)) <= 0) await ctx.redis.del(key);
}

/**
 * Password asked again before adding a way to sign in (see confirmPasswordBody). Accounts without
 * a password (single sign-on) have nothing to confirm with.
 */
export async function confirmPassword(ctx: AppContext, user: UserRow, password?: string) {
  if (!user.passwordHash) return;
  await reserveAttempt(ctx, user.email);
  if (!(await verifyPassword(user.passwordHash, password ?? '')))
    throw badRequest('Mot de passe incorrect', 'INVALID_PASSWORD');
  await releaseAttempt(ctx, user.email);
}

/** Refresh tokens a session no longer accepts (older than the previous one), kept to detect theft. */
const retiredKey = (sessionId: string) => `refresh-retired:${sessionId}`;
const RETIRED_KEPT = 500;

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
  /** Kind of session expected: connectors (OAuth) and apps do not refresh each other's tokens. */
  only?: 'mcp' | 'app',
): Promise<
  | { ok: true; user: UserRow; session: SessionRow; accessToken: string; refreshToken?: string }
  | { ok: false; code: string; message: string }
> {
  const fail = (message = 'Session expirée', code = 'INVALID_REFRESH') =>
    ({ ok: false, code, message }) as const;
  const parsed = raw ? parseRefreshToken(raw) : null;
  if (!parsed) return fail();

  const [session] = await ctx.db.select().from(sessions).where(eq(sessions.id, parsed.sessionId));
  if (!session) return fail();
  // Ended on purpose (logout elsewhere, revoked device, security): the device is told so, and
  // erases what it kept for offline use. An expired session only asks to sign in again.
  const revoked = () => fail('Session révoquée, reconnectez-vous', 'SESSION_REVOKED');
  if (session.revokedAt) return revoked();
  if (session.expiresAt < new Date()) return fail();
  // Before anything is rotated: a token of another kind of session is refused untouched.
  if (only && (session.deviceType === 'mcp') !== (only === 'mcp')) return fail();
  const [user] = await ctx.db.select().from(users).where(eq(users.id, session.userId));
  if (!user) return fail();
  if (user.disabledAt) return revoked();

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
      // The token before the previous one is no longer accepted: remembered, so that its reuse
      // (theft: the thief or the owner is several rotations behind) revokes the session.
      if (session.prevRefreshHash) {
        const key = retiredKey(session.id);
        await ctx.redis
          .multi()
          .zadd(key, Date.now(), session.prevRefreshHash)
          .zremrangebyrank(key, 0, -RETIRED_KEPT - 1)
          .expire(key, ctx.config.REFRESH_TOKEN_TTL_DAYS * 86_400)
          .exec();
      }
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

  const previous = session.prevRefreshHash && safeEqual(hash, session.prevRefreshHash);
  if (previous) {
    const rotatedAt = session.refreshRotatedAt?.getTime() ?? 0;
    if (Date.now() - rotatedAt <= REFRESH_GRACE_MS) {
      // Parallel request: the client already holds (or is receiving) the newer token.
      return { ok: true, user, session, accessToken };
    }
  }
  if (previous || (await ctx.redis.zscore(retiredKey(session.id), hash)) !== null) {
    // An old token was replayed: assume theft and kill the whole session.
    await ctx.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, session.id));
    await markSessionsRevoked(ctx, [session.id]);
    req.log.warn({ sessionId: session.id }, 'refresh token reuse detected, session revoked');
    return fail('Session révoquée par sécurité, reconnectez-vous', 'TOKEN_REUSE');
  }
  return fail();
}
