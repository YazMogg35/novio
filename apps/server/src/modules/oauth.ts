// OAuth 2.1 authorization server for the MCP connector: discovery documents (RFC 8414, RFC 9728),
// dynamic client registration (RFC 7591, public clients), authorization code with PKCE (S256) and
// refresh tokens. A grant is a session of the user (device type "mcp"): listed with the other
// devices and revoked the same way; access tokens are the usual Novio access tokens.
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { oauthClients, users } from '@novio/db';
import { errorResponse, idParams, oauthAuthorizeBody, oauthClientSchema } from '@novio/shared';
import type { AppContext } from '../context';
import { randomToken, sha256 } from '../lib/crypto';
import { badRequest, notFound } from '../lib/errors';
import { requireAuth } from '../plugins/auth';
import { issueSession, refreshSession } from './auth/service';

const SCOPE = 'novio';
const CODE_TTL_SECONDS = 300;
const codeKey = (code: string) => `oauth-code:${sha256(code)}`;

interface PendingCode {
  clientId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
}

/** Redirect URIs of AI assistants: HTTPS, or a local loopback address (desktop clients). */
function validRedirectUri(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.hash) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

/** `/.well-known/…` (site root): where clients discover the MCP endpoint's authorization server. */
export function oauthDiscoveryRoutes(ctx: AppContext): FastifyPluginAsync {
  return async (app) => {
    const base = ctx.config.PUBLIC_URL;
    const resource = {
      resource: `${base}/api/mcp`,
      authorization_servers: [base],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ['header'],
      resource_name: 'Novio',
    };
    const server = {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/api/oauth/token`,
      registration_endpoint: `${base}/api/oauth/register`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [SCOPE],
    };
    const hide = { schema: { hide: true } };
    app.get('/.well-known/oauth-protected-resource', hide, async () => resource);
    app.get('/.well-known/oauth-protected-resource/api/mcp', hide, async () => resource);
    app.get('/.well-known/oauth-authorization-server', hide, async () => server);
  };
}

/** `/api/oauth/…`: registration, consent (from the web app) and token endpoints. */
export function oauthRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    // The token endpoint receives application/x-www-form-urlencoded bodies (RFC 6749).
    app.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string' },
      (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))),
    );
    const tags = ['oauth'];
    const oauthError = (reply: FastifyReply, error: string, description: string, status = 400) =>
      reply
        .code(status)
        .header('cache-control', 'no-store')
        .send({ error, error_description: description });

    app.post(
      '/register',
      {
        config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
        schema: {
          tags,
          summary: 'Enregistrement dynamique d’un client OAuth (RFC 7591)',
          body: z.record(z.string(), z.unknown()),
        },
      },
      async (req, reply) => {
        const body = req.body;
        const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
        if (
          uris.length === 0 ||
          uris.length > 10 ||
          !uris.every((u) => typeof u === 'string' && u.length <= 2000 && validRedirectUri(u))
        ) {
          return oauthError(
            reply,
            'invalid_redirect_uri',
            'Adresses de retour invalides (HTTPS requis)',
          );
        }
        const name =
          typeof body.client_name === 'string' && body.client_name.trim()
            ? body.client_name.trim().slice(0, 100)
            : 'Assistant IA';
        const [client] = await ctx.db
          .insert(oauthClients)
          .values({ name, redirectUris: uris as string[] })
          .returning();
        return reply
          .code(201)
          .header('cache-control', 'no-store')
          .send({
            client_id: client!.id,
            client_name: client!.name,
            redirect_uris: client!.redirectUris,
            client_id_issued_at: Math.floor(client!.createdAt.getTime() / 1000),
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
            scope: SCOPE,
          });
      },
    );

    app.get(
      '/clients/:id',
      {
        onRequest: app.authenticate,
        schema: {
          tags,
          summary: 'Client OAuth (page de consentement)',
          params: idParams,
          response: { 200: oauthClientSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const [client] = await ctx.db
          .select()
          .from(oauthClients)
          .where(eq(oauthClients.id, req.params.id));
        if (!client) throw notFound('Application inconnue');
        return { id: client.id, name: client.name, redirectUris: client.redirectUris };
      },
    );

    app.post(
      '/authorize',
      {
        onRequest: app.authenticate,
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
        schema: {
          tags,
          summary: 'Accepter ou refuser l’accès d’un client (page de consentement)',
          body: oauthAuthorizeBody,
          response: { 200: z.object({ redirect: z.string() }), 400: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const b = req.body;
        const [client] = await ctx.db
          .select()
          .from(oauthClients)
          .where(eq(oauthClients.id, b.clientId));
        if (!client || !client.redirectUris.includes(b.redirectUri))
          throw badRequest('Application ou adresse de retour inconnue', 'INVALID_CLIENT');
        const target = new URL(b.redirectUri);
        if (b.state) target.searchParams.set('state', b.state);
        target.searchParams.set('iss', ctx.config.PUBLIC_URL);
        if (!b.approve) {
          target.searchParams.set('error', 'access_denied');
          return { redirect: target.toString() };
        }
        const code = randomToken(32);
        const pending: PendingCode = {
          clientId: client.id,
          userId,
          redirectUri: b.redirectUri,
          codeChallenge: b.codeChallenge,
        };
        await ctx.redis.set(codeKey(code), JSON.stringify(pending), 'EX', CODE_TTL_SECONDS);
        target.searchParams.set('code', code);
        return { redirect: target.toString() };
      },
    );

    app.post(
      '/token',
      {
        config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
        schema: {
          tags,
          summary: 'Jetons OAuth (code d’autorisation + PKCE, ou refresh token)',
          body: z.record(z.string(), z.unknown()),
        },
      },
      async (req, reply) => {
        const body = req.body as Record<string, unknown>;
        const str = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : '');
        const tokens = (accessToken: string, refreshToken?: string) =>
          reply.header('cache-control', 'no-store').send({
            access_token: accessToken,
            token_type: 'Bearer',
            expires_in: ctx.config.ACCESS_TOKEN_TTL,
            ...(refreshToken ? { refresh_token: refreshToken } : {}),
            scope: SCOPE,
          });

        if (str('grant_type') === 'authorization_code') {
          const raw = await ctx.redis.getdel(codeKey(str('code')));
          if (!raw) return oauthError(reply, 'invalid_grant', 'Code invalide ou expiré');
          const pending = JSON.parse(raw) as PendingCode;
          if (pending.clientId !== str('client_id') || pending.redirectUri !== str('redirect_uri'))
            return oauthError(reply, 'invalid_grant', 'Code émis pour un autre client');
          const verifier = str('code_verifier');
          const challenge = createHash('sha256').update(verifier).digest('base64url');
          if (verifier.length < 43 || challenge !== pending.codeChallenge)
            return oauthError(reply, 'invalid_grant', 'Vérification PKCE échouée');
          const [user] = await ctx.db.select().from(users).where(eq(users.id, pending.userId));
          const [client] = await ctx.db
            .select()
            .from(oauthClients)
            .where(eq(oauthClients.id, pending.clientId));
          if (!user || user.disabledAt || !client)
            return oauthError(reply, 'invalid_grant', 'Compte ou application indisponible');
          // In use: kept by the clean-up of registrations that never led to a connection.
          await ctx.db
            .update(oauthClients)
            .set({ lastUsedAt: new Date() })
            .where(eq(oauthClients.id, client.id));
          const session = await issueSession(ctx, user, { name: client.name, type: 'mcp' }, req);
          return tokens(session.accessToken, session.refreshToken);
        }

        if (str('grant_type') === 'refresh_token') {
          const result = await refreshSession(ctx, str('refresh_token'), req, 'mcp');
          if (!result.ok) return oauthError(reply, 'invalid_grant', result.message);
          return tokens(result.accessToken, result.refreshToken);
        }
        return oauthError(reply, 'unsupported_grant_type', 'Type de demande non pris en charge');
      },
    );
  };
}
