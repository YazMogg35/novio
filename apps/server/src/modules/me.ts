import { and, count, desc, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { recoveryCodes, sessions, users } from '@novio/db';
import {
  changePasswordBody,
  errorResponse,
  idParams,
  recoveryCodesStatus,
  sessionSchema,
  confirmPasswordBody,
  totpCodeBody,
  totpDisableBody,
  totpEnableResponse,
  totpSetupResponse,
  updateMeBody,
  userSchema,
  FULL_MCP_PERMISSIONS,
  mcpPermissions,
  type McpPermissions,
} from '@novio/shared';
import type { AppContext } from '../context';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../lib/errors';
import { hashPassword, verifyPassword } from '../lib/password';
import { noContent } from '../lib/schemas';
import {
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  otpauthUrl,
  verifyTotp,
} from '../lib/totp';
import { markSessionsRevoked, requireAuth } from '../plugins/auth';
import { invalidateResetLinks } from './auth/password-reset';
import { verifySecondFactor } from './auth/second-factor';
import { clearFailures, confirmPassword, reserveAttempt } from './auth/service';
import { sendSecurityAlert } from './notify';
import { toUserDto } from './users';

export function meRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);

    const loadUser = async (id: string) => {
      const [user] = await ctx.db.select().from(users).where(eq(users.id, id));
      if (!user) throw unauthorized();
      return user;
    };

    /** New set of recovery codes (the previous ones stop working), shown once to the user. */
    const replaceRecoveryCodes = async (
      userId: string,
      also?: (tx: Parameters<Parameters<typeof ctx.db.transaction>[0]>[0]) => Promise<unknown>,
    ) => {
      const codes = generateRecoveryCodes();
      await ctx.db.transaction(async (tx) => {
        await also?.(tx);
        await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
        await tx
          .insert(recoveryCodes)
          .values(codes.map((c) => ({ userId, codeHash: sha256(normalizeRecoveryCode(c)) })));
      });
      return codes;
    };

    app.get(
      '/',
      { schema: { tags: ['me'], summary: 'Utilisateur connecté', response: { 200: userSchema } } },
      async (req) => toUserDto(await loadUser(requireAuth(req).userId)),
    );

    app.patch(
      '/',
      {
        schema: {
          tags: ['me'],
          summary: 'Modifier son profil',
          body: updateMeBody,
          response: { 200: userSchema },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        if (Object.keys(req.body).length === 0) return toUserDto(await loadUser(userId));
        const { preferences, ...profile } = req.body;
        const [user] = await ctx.db
          .update(users)
          .set({
            ...profile,
            // Top-level preference keys are replaced, the others are kept.
            ...(preferences
              ? { preferences: sql`${users.preferences} || ${JSON.stringify(preferences)}::jsonb` }
              : {}),
          })
          .where(eq(users.id, userId))
          .returning();
        return toUserDto(user!);
      },
    );

    app.post(
      '/password',
      {
        config: {
          rateLimit: { max: ctx.config.RATE_LIMIT_AUTH_PER_MINUTE, timeWindow: '1 minute' },
        },
        schema: {
          tags: ['me'],
          summary: 'Changer de mot de passe (révoque les autres sessions)',
          body: changePasswordBody,
          response: { 204: noContent, 400: errorResponse },
        },
      },
      async (req, reply) => {
        const auth = requireAuth(req);
        const user = await loadUser(auth.userId);
        if (user.passwordHash) {
          if (
            !req.body.currentPassword ||
            !(await verifyPassword(user.passwordHash, req.body.currentPassword))
          ) {
            throw badRequest('Mot de passe actuel incorrect', 'INVALID_PASSWORD');
          }
        }
        await ctx.db
          .update(users)
          .set({ passwordHash: await hashPassword(req.body.newPassword) })
          .where(eq(users.id, user.id));
        await invalidateResetLinks(ctx, user.id);
        await revokeOthers(auth.userId, auth.sessionId);
        await sendSecurityAlert(ctx, user, 'password');
        reply.code(204).send(null);
      },
    );

    // ---------------------------------------------------------------- sessions

    const revokeOthers = async (userId: string, keep: string) => {
      const revoked = await ctx.db
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.userId, userId), ne(sessions.id, keep), isNull(sessions.revokedAt)))
        .returning({ id: sessions.id });
      await markSessionsRevoked(
        ctx,
        revoked.map((r) => r.id),
      );
    };

    app.get(
      '/sessions',
      {
        schema: {
          tags: ['me'],
          summary: 'Sessions actives (appareils)',
          response: { 200: z.array(sessionSchema) },
        },
      },
      async (req) => {
        const auth = requireAuth(req);
        const rows = await ctx.db
          .select()
          .from(sessions)
          .where(
            and(
              eq(sessions.userId, auth.userId),
              isNull(sessions.revokedAt),
              gt(sessions.expiresAt, new Date()),
            ),
          )
          .orderBy(desc(sessions.lastUsedAt));
        return rows.map((s) => ({
          id: s.id,
          deviceName: s.deviceName,
          deviceType: s.deviceType,
          userAgent: s.userAgent,
          ip: s.ip,
          createdAt: s.createdAt.toISOString(),
          lastUsedAt: s.lastUsedAt.toISOString(),
          current: s.id === auth.sessionId,
        }));
      },
    );

    app.delete(
      '/sessions/:id',
      {
        schema: {
          tags: ['me'],
          summary: 'Révoquer une session',
          params: idParams,
          response: { 204: noContent, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const auth = requireAuth(req);
        const revoked = await ctx.db
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(sessions.id, req.params.id),
              eq(sessions.userId, auth.userId),
              isNull(sessions.revokedAt),
            ),
          )
          .returning({ id: sessions.id });
        if (revoked.length === 0) throw notFound('Session introuvable');
        await markSessionsRevoked(ctx, [req.params.id]);
        reply.code(204).send(null);
      },
    );

    // ---------------------------------------------------------------- MCP connections

    /** An active MCP connection of the user (404 otherwise). */
    const mcpSession = async (userId: string, id: string) => {
      const [session] = await ctx.db
        .select()
        .from(sessions)
        .where(
          and(
            eq(sessions.id, id),
            eq(sessions.userId, userId),
            eq(sessions.deviceType, 'mcp'),
            isNull(sessions.revokedAt),
          ),
        );
      if (!session) throw notFound('Connexion introuvable');
      return session;
    };

    app.get(
      '/sessions/:id/mcp-permissions',
      {
        schema: {
          tags: ['me'],
          summary: 'Droits d’une connexion MCP (par espace et type de contenu)',
          params: idParams,
          response: { 200: mcpPermissions, 404: errorResponse },
        },
      },
      async (req) => {
        const session = await mcpSession(requireAuth(req).userId, req.params.id);
        return (session.mcpPermissions as McpPermissions | null) ?? FULL_MCP_PERMISSIONS;
      },
    );

    app.put(
      '/sessions/:id/mcp-permissions',
      {
        schema: {
          tags: ['me'],
          summary: 'Modifier les droits d’une connexion MCP',
          params: idParams,
          body: mcpPermissions,
          response: { 200: mcpPermissions, 403: errorResponse, 404: errorResponse },
        },
      },
      async (req) => {
        const auth = requireAuth(req);
        // A connection cannot widen its own rights.
        if (auth.mcp) throw forbidden('Réglage réservé à l’application Novio');
        await mcpSession(auth.userId, req.params.id);
        await ctx.db
          .update(sessions)
          .set({ mcpPermissions: req.body })
          .where(eq(sessions.id, req.params.id));
        return req.body;
      },
    );

    app.delete(
      '/sessions',
      {
        schema: {
          tags: ['me'],
          summary: 'Révoquer toutes les autres sessions',
          response: { 204: noContent },
        },
      },
      async (req, reply) => {
        const auth = requireAuth(req);
        await revokeOthers(auth.userId, auth.sessionId);
        reply.code(204).send(null);
      },
    );

    // ---------------------------------------------------------------- TOTP

    app.post(
      '/totp/setup',
      {
        schema: {
          tags: ['me'],
          summary: 'Préparer la 2FA TOTP (secret + URL otpauth pour QR code)',
          body: confirmPasswordBody,
          response: { 200: totpSetupResponse, 409: errorResponse },
        },
      },
      async (req) => {
        const user = await loadUser(requireAuth(req).userId);
        if (user.totpEnabledAt) throw conflict('La double authentification est déjà activée');
        await confirmPassword(ctx, user, req.body?.password);
        const secret = generateTotpSecret();
        await ctx.db
          .update(users)
          .set({ totpSecretEnc: ctx.secrets.encrypt(secret) })
          .where(eq(users.id, user.id));
        return { secret, otpauthUrl: otpauthUrl(secret, user.email) };
      },
    );

    app.post(
      '/totp/enable',
      {
        schema: {
          tags: ['me'],
          summary: 'Activer la 2FA en validant un premier code',
          body: totpCodeBody,
          response: { 200: totpEnableResponse, 400: errorResponse, 409: errorResponse },
        },
      },
      async (req) => {
        const user = await loadUser(requireAuth(req).userId);
        if (user.totpEnabledAt) throw conflict('La double authentification est déjà activée');
        if (!user.totpSecretEnc)
          throw badRequest("Lancez d'abord la configuration", 'TOTP_NOT_SETUP');
        if (verifyTotp(ctx.secrets.decrypt(user.totpSecretEnc), req.body.code) === null) {
          throw badRequest('Code invalide', 'INVALID_TOTP');
        }
        const codes = await replaceRecoveryCodes(user.id, async (tx) => {
          await tx.update(users).set({ totpEnabledAt: new Date() }).where(eq(users.id, user.id));
        });
        await sendSecurityAlert(ctx, user, 'totp_enabled');
        return { recoveryCodes: codes };
      },
    );

    app.get(
      '/totp/recovery-codes',
      {
        schema: {
          tags: ['me'],
          summary: 'Nombre de codes de secours encore utilisables',
          response: { 200: recoveryCodesStatus },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const [row] = await ctx.db
          .select({ remaining: count() })
          .from(recoveryCodes)
          .where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)));
        return { remaining: row?.remaining ?? 0 };
      },
    );

    app.post(
      '/totp/recovery-codes',
      {
        config: {
          rateLimit: { max: ctx.config.RATE_LIMIT_AUTH_PER_MINUTE, timeWindow: '1 minute' },
        },
        schema: {
          tags: ['me'],
          summary: 'Générer de nouveaux codes de secours (les anciens sont invalidés)',
          body: totpCodeBody,
          response: { 200: totpEnableResponse, 400: errorResponse },
        },
      },
      async (req) => {
        const user = await loadUser(requireAuth(req).userId);
        if (!user.totpEnabledAt)
          throw badRequest("La double authentification n'est pas activée", 'TOTP_NOT_ENABLED');
        // Same counter as the login: codes cannot be guessed from an open session either.
        await reserveAttempt(ctx, user.email);
        if (!(await verifySecondFactor(ctx, user, req.body.code)))
          throw badRequest('Code invalide', 'INVALID_TOTP');
        await clearFailures(ctx, user.email);
        const codes = await replaceRecoveryCodes(user.id);
        await sendSecurityAlert(ctx, user, 'recovery_codes');
        return { recoveryCodes: codes };
      },
    );

    app.post(
      '/totp/disable',
      {
        config: {
          rateLimit: { max: ctx.config.RATE_LIMIT_AUTH_PER_MINUTE, timeWindow: '1 minute' },
        },
        schema: {
          tags: ['me'],
          summary: 'Désactiver la 2FA',
          body: totpDisableBody,
          response: { 204: noContent, 400: errorResponse },
        },
      },
      async (req, reply) => {
        const user = await loadUser(requireAuth(req).userId);
        if (!user.totpEnabledAt)
          throw badRequest("La double authentification n'est pas activée", 'TOTP_NOT_ENABLED');
        await reserveAttempt(ctx, user.email);
        if (
          user.passwordHash &&
          !(await verifyPassword(user.passwordHash, req.body.password ?? ''))
        ) {
          throw badRequest('Mot de passe incorrect', 'INVALID_PASSWORD');
        }
        if (!(await verifySecondFactor(ctx, user, req.body.code)))
          throw badRequest('Code invalide', 'INVALID_TOTP');
        await clearFailures(ctx, user.email);
        await ctx.db.transaction(async (tx) => {
          await tx
            .update(users)
            .set({ totpEnabledAt: null, totpSecretEnc: null })
            .where(eq(users.id, user.id));
          await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, user.id));
        });
        await sendSecurityAlert(ctx, user, 'totp_disabled');
        reply.code(204).send(null);
      },
    );
  };
}
