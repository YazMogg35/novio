import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import * as oidc from 'openid-client';
import { z } from 'zod';
import { userIdentities, users } from '@novio/db';
import type { AppContext } from '../../context';
import { safeEqual } from '../../lib/crypto';
import { notFound } from '../../lib/errors';
import { createWorkspace } from '../workspaces/service';
import { defaultDevice, issueSession, setRefreshCookie } from './service';

const PROVIDER = 'oidc';
const STATE_TTL = 600;
const STATE_COOKIE = 'novio_oidc';

interface PendingLogin {
  codeVerifier: string;
  nonce: string;
}

export function oidcRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    let configPromise: Promise<oidc.Configuration> | null = null;
    const getConfig = () => {
      configPromise ??= (async () => {
        const issuer = new URL(ctx.config.OIDC_ISSUER!);
        const config = await oidc.discovery(
          issuer,
          ctx.config.OIDC_CLIENT_ID!,
          ctx.config.OIDC_CLIENT_SECRET,
          undefined,
          issuer.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : undefined,
        );
        return config;
      })().catch((err: unknown) => {
        configPromise = null;
        throw err;
      });
      return configPromise;
    };
    const redirectUri = `${ctx.config.PUBLIC_URL}/api/auth/oidc/callback`;

    app.get(
      '/start',
      {
        schema: {
          tags: ['auth'],
          summary: 'Démarrer une connexion OIDC (redirection)',
          hide: !ctx.config.OIDC_ENABLED,
        },
      },
      async (_req, reply) => {
        if (!ctx.config.OIDC_ENABLED) throw notFound('OIDC désactivé');
        const config = await getConfig();
        const codeVerifier = oidc.randomPKCECodeVerifier();
        const state = oidc.randomState();
        const nonce = oidc.randomNonce();
        const pending: PendingLogin = { codeVerifier, nonce };
        await ctx.redis.set(`oidc:${state}`, JSON.stringify(pending), 'EX', STATE_TTL);
        // Ties the sign-in to this browser: the return address alone, sent to someone else, must
        // not sign that person in to the account of whoever started it.
        reply.setCookie(STATE_COOKIE, state, {
          httpOnly: true,
          secure: ctx.config.secureCookies,
          sameSite: 'lax',
          path: '/api/auth/oidc',
          maxAge: STATE_TTL,
        });
        const url = oidc.buildAuthorizationUrl(config, {
          redirect_uri: redirectUri,
          scope: ctx.config.OIDC_SCOPES,
          code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
          code_challenge_method: 'S256',
          state,
          nonce,
        });
        return reply.redirect(url.href);
      },
    );

    app.get(
      '/callback',
      {
        schema: {
          tags: ['auth'],
          summary: 'Retour du fournisseur OIDC',
          hide: !ctx.config.OIDC_ENABLED,
          querystring: z.object({ state: z.string().optional() }).loose(),
        },
      },
      async (req, reply) => {
        if (!ctx.config.OIDC_ENABLED) throw notFound('OIDC désactivé');
        const fail = (code: string) => reply.redirect(`/login?error=${code}`);
        const state = req.query.state;
        const started = req.cookies[STATE_COOKIE];
        reply.clearCookie(STATE_COOKIE, { path: '/api/auth/oidc' });
        const raw = state ? await ctx.redis.getdel(`oidc:${state}`) : null;
        if (!state || !raw || !started || !safeEqual(started, state)) return fail('oidc_state');
        const pending = JSON.parse(raw) as PendingLogin;

        let claims: oidc.IDToken | undefined;
        try {
          const config = await getConfig();
          const currentUrl = new URL(req.url, ctx.config.publicOrigin);
          const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
            pkceCodeVerifier: pending.codeVerifier,
            expectedState: state,
            expectedNonce: pending.nonce,
          });
          claims = tokens.claims();
        } catch (err) {
          req.log.warn({ err }, 'OIDC callback failed');
          return fail('oidc_failed');
        }
        if (!claims) return fail('oidc_failed');

        const subject = claims.sub;
        const email = typeof claims.email === 'string' ? claims.email : null;
        const emailVerified = claims.email_verified === true;
        const name =
          (typeof claims.name === 'string' && claims.name) ||
          (typeof claims.preferred_username === 'string' && claims.preferred_username) ||
          email?.split('@')[0] ||
          'Utilisateur';

        let user = (
          await ctx.db
            .select({ u: users })
            .from(userIdentities)
            .innerJoin(users, eq(users.id, userIdentities.userId))
            .where(and(eq(userIdentities.provider, PROVIDER), eq(userIdentities.subject, subject)))
        )[0]?.u;

        if (!user && email) {
          const [existing] = await ctx.db.select().from(users).where(eq(users.email, email));
          if (existing) {
            if (!ctx.config.OIDC_ALLOW_EMAIL_LINKING || !emailVerified)
              return fail('oidc_email_exists');
            await ctx.db
              .insert(userIdentities)
              .values({ userId: existing.id, provider: PROVIDER, subject });
            user = existing;
          }
        }

        if (!user) {
          const count = await ctx.db.$count(users);
          if (!email) return fail('oidc_no_email');
          if (!ctx.config.OIDC_AUTO_REGISTER && count > 0) return fail('oidc_not_allowed');
          if (ctx.config.OIDC_REQUIRE_VERIFIED_EMAIL && !emailVerified)
            return fail('oidc_email_unverified');
          user = await ctx.db.transaction(async (tx) => {
            const [created] = await tx
              .insert(users)
              .values({ email, name, instanceRole: count === 0 ? 'admin' : 'member' })
              .returning();
            await tx
              .insert(userIdentities)
              .values({ userId: created!.id, provider: PROVIDER, subject });
            await createWorkspace(tx, created!.id, `Espace de ${name}`);
            return created!;
          });
        }
        if (user.disabledAt) return fail('account_disabled');

        const { refreshToken } = await issueSession(ctx, user, defaultDevice, req);
        setRefreshCookie(ctx, reply, refreshToken);
        return reply.redirect('/');
      },
    );
  };
}
