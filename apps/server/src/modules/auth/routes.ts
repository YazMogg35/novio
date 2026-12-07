import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { sessions, users, workspaceInvites, workspaceMembers } from '@novio/db';
import {
  authConfigResponse,
  authTokensResponse,
  errorResponse,
  loginBody,
  loginResponse,
  loginTotpBody,
  refreshBody,
  registerBody,
} from '@novio/shared';
import type { AppContext } from '../../context';
import { safeEqual, sha256 } from '../../lib/crypto';
import { badRequest, forbidden, unauthorized } from '../../lib/errors';
import { noContent } from '../../lib/schemas';
import { getDummyHash, hashPassword, verifyPassword } from '../../lib/password';
import { parseRefreshToken } from '../../lib/tokens';
import { markSessionsRevoked } from '../../plugins/auth';
import { getInstanceSettings } from '../settings';
import { createWorkspace } from '../workspaces/service';
import { grantInvitePage } from '../pages/permissions';
import { passkeyLoginRoutes } from '../passkeys';
import { oidcRoutes } from './oidc';
import { passwordResetRoutes } from './password-reset';
import { verifySecondFactor } from './second-factor';
import {
  assertNotLocked,
  authResponse,
  clearFailures,
  clearRefreshCookie,
  defaultDevice,
  findUserByEmail,
  issueSession,
  recordFailure,
  REFRESH_COOKIE,
  refreshSession,
} from './service';

export function authRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    const strictLimit = {
      rateLimit: { max: ctx.config.RATE_LIMIT_AUTH_PER_MINUTE, timeWindow: '1 minute' },
    };

    app.get(
      '/config',
      {
        schema: {
          tags: ['auth'],
          summary: "Configuration d'authentification",
          response: { 200: authConfigResponse },
        },
      },
      async () => {
        const [{ count }] = (await ctx.db
          .select({ count: sql<number>`count(*)::int` })
          .from(users)) as [{ count: number }];
        const settings = await getInstanceSettings(ctx);
        return {
          needsSetup: count === 0,
          registrationMode: settings.registrationMode,
          oidc: { enabled: ctx.config.OIDC_ENABLED, name: ctx.config.OIDC_NAME },
          mail: ctx.mailer.enabled,
        };
      },
    );

    app.post(
      '/register',
      {
        config: strictLimit,
        schema: {
          tags: ['auth'],
          summary: 'Créer un compte (le premier compte devient administrateur)',
          body: registerBody,
          response: {
            201: authTokensResponse,
            400: errorResponse,
            403: errorResponse,
            409: errorResponse,
          },
        },
      },
      async (req, reply) => {
        const { email, name, password, inviteToken } = req.body;
        const device = req.body.device ?? defaultDevice;
        const passwordHash = await hashPassword(password);

        const user = await ctx.db.transaction(async (tx) => {
          // Serialize registrations so that exactly one "first user" becomes admin.
          await tx.execute(sql`SELECT pg_advisory_xact_lock(727002)`);
          const [{ count }] = (await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(users)) as [{ count: number }];
          const isFirst = count === 0;

          let invite: typeof workspaceInvites.$inferSelect | undefined;
          if (inviteToken) {
            [invite] = await tx
              .select()
              .from(workspaceInvites)
              .where(
                and(
                  eq(workspaceInvites.tokenHash, sha256(inviteToken)),
                  isNull(workspaceInvites.acceptedAt),
                  gt(workspaceInvites.expiresAt, new Date()),
                ),
              );
            if (!invite) throw badRequest('Invitation invalide ou expirée', 'INVALID_INVITE');
            if (invite.email.toLowerCase() !== email.toLowerCase()) {
              throw badRequest(
                'Cette invitation a été envoyée à une autre adresse e-mail',
                'INVITE_EMAIL_MISMATCH',
              );
            }
          } else if (!isFirst && (await getInstanceSettings(ctx)).registrationMode === 'invite') {
            throw forbidden(
              'Les inscriptions se font uniquement sur invitation',
              'REGISTRATION_CLOSED',
            );
          }

          const [existing] = await tx
            .select({ id: users.id })
            .from(users)
            .where(eq(users.email, email));
          if (existing)
            throw badRequest('Un compte existe déjà avec cette adresse e-mail', 'EMAIL_TAKEN');

          const [created] = await tx
            .insert(users)
            .values({ email, name, passwordHash, instanceRole: isFirst ? 'admin' : 'member' })
            .returning();
          await createWorkspace(tx, created!.id, `Espace de ${name}`);
          if (invite) {
            await tx
              .insert(workspaceMembers)
              .values({ workspaceId: invite.workspaceId, userId: created!.id, role: invite.role })
              .onConflictDoNothing();
            await tx
              .update(workspaceInvites)
              .set({ acceptedAt: new Date(), acceptedBy: created!.id })
              .where(eq(workspaceInvites.id, invite.id));
            await grantInvitePage(tx, invite, created!.id);
          }
          return created!;
        });

        const tokens = await issueSession(ctx, user, device, req);
        reply.code(201);
        return authResponse(ctx, reply, user, device, tokens);
      },
    );

    app.post(
      '/login',
      {
        config: strictLimit,
        schema: {
          tags: ['auth'],
          summary: 'Connexion par e-mail et mot de passe',
          description: 'Renvoie `mfaRequired` + `mfaToken` si la 2FA est activée.',
          body: loginBody,
          response: { 200: loginResponse, 401: errorResponse, 429: errorResponse },
        },
      },
      async (req, reply) => {
        const { email, password } = req.body;
        const device = req.body.device ?? defaultDevice;
        await assertNotLocked(ctx, email);
        const user = await findUserByEmail(ctx, email);
        const ok = await verifyPassword(user?.passwordHash ?? (await getDummyHash()), password);
        if (!user || !user.passwordHash || !ok) {
          await recordFailure(ctx, email);
          throw unauthorized('E-mail ou mot de passe incorrect', 'INVALID_CREDENTIALS');
        }
        if (user.disabledAt) throw forbidden('Ce compte est désactivé', 'ACCOUNT_DISABLED');
        if (user.totpEnabledAt) {
          return {
            mfaRequired: true as const,
            mfaToken: await ctx.tokens.signMfa(user.id, device),
          };
        }
        await clearFailures(ctx, email);
        return authResponse(ctx, reply, user, device, await issueSession(ctx, user, device, req));
      },
    );

    app.post(
      '/login/totp',
      {
        config: strictLimit,
        schema: {
          tags: ['auth'],
          summary: 'Second facteur (code TOTP ou code de secours)',
          body: loginTotpBody,
          response: { 200: authTokensResponse, 401: errorResponse, 429: errorResponse },
        },
      },
      async (req, reply) => {
        let pending: Awaited<ReturnType<typeof ctx.tokens.verifyMfa>>;
        try {
          pending = await ctx.tokens.verifyMfa(req.body.mfaToken);
        } catch {
          throw unauthorized('Étape de connexion expirée, recommencez', 'MFA_EXPIRED');
        }
        const [user] = await ctx.db.select().from(users).where(eq(users.id, pending.userId));
        if (!user || user.disabledAt) throw unauthorized();
        await assertNotLocked(ctx, user.email);
        if (!(await verifySecondFactor(ctx, user, req.body.code))) {
          await recordFailure(ctx, user.email);
          throw unauthorized('Code invalide', 'INVALID_TOTP');
        }
        await clearFailures(ctx, user.email);
        return authResponse(
          ctx,
          reply,
          user,
          pending.device,
          await issueSession(ctx, user, pending.device, req),
        );
      },
    );

    app.post(
      '/refresh',
      {
        config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
        schema: {
          tags: ['auth'],
          summary: "Renouveler le jeton d'accès (rotation du refresh token)",
          description:
            'Le refresh token est lu dans le cookie httpOnly (web) ou dans le corps (`refreshToken`, applications natives).',
          body: refreshBody,
          response: { 200: authTokensResponse, 401: errorResponse },
        },
      },
      async (req, reply) => {
        const raw = req.body?.refreshToken ?? req.cookies[REFRESH_COOKIE];
        const fromCookie = !req.body?.refreshToken;
        const result = await refreshSession(ctx, raw, req);
        if (!result.ok) {
          clearRefreshCookie(ctx, reply);
          throw unauthorized(result.message, result.code);
        }
        const device = {
          name: result.session.deviceName,
          type: fromCookie ? ('web' as const) : result.session.deviceType,
        };
        return authResponse(ctx, reply, result.user, device, {
          accessToken: result.accessToken,
          ...(result.refreshToken ? { refreshToken: result.refreshToken } : {}),
        });
      },
    );

    app.post(
      '/logout',
      {
        schema: {
          tags: ['auth'],
          summary: 'Déconnexion (révoque la session courante)',
          body: refreshBody,
          response: { 204: noContent },
        },
      },
      async (req, reply) => {
        const raw = req.body?.refreshToken ?? req.cookies[REFRESH_COOKIE];
        const parsed = raw ? parseRefreshToken(raw) : null;
        if (parsed) {
          const [session] = await ctx.db
            .select()
            .from(sessions)
            .where(eq(sessions.id, parsed.sessionId));
          const hash = sha256(parsed.secret);
          if (
            session &&
            (safeEqual(hash, session.refreshHash) ||
              (session.prevRefreshHash !== null && safeEqual(hash, session.prevRefreshHash)))
          ) {
            await ctx.db
              .update(sessions)
              .set({ revokedAt: new Date() })
              .where(eq(sessions.id, session.id));
            await markSessionsRevoked(ctx, [session.id]);
          }
        }
        clearRefreshCookie(ctx, reply);
        reply.code(204).send(null);
      },
    );

    await app.register(oidcRoutes(ctx), { prefix: '/oidc' });
    await app.register(passkeyLoginRoutes(ctx), { prefix: '/passkey' });
    await app.register(passwordResetRoutes(ctx), { prefix: '/password' });
  };
}
