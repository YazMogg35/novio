import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { userPasskeys, users } from '@novio/db';
import {
  authTokensResponse,
  errorResponse,
  idParams,
  passkeyLoginBody,
  passkeyLoginOptionsResponse,
  passkeyRegisterBody,
  passkeySchema,
  renamePasskeyBody,
  confirmPasswordBody,
  webauthnJson,
} from '@novio/shared';
import type { AppContext } from '../context';
import { randomToken } from '../lib/crypto';
import { badRequest, forbidden, notFound, unauthorized } from '../lib/errors';
import { noContent } from '../lib/schemas';
import { requireAuth } from '../plugins/auth';
import { authResponse, confirmPassword, defaultDevice, issueSession } from './auth/service';
import { sendSecurityAlert } from './notify';

const CHALLENGE_TTL = 300;

const toPasskeyDto = (p: typeof userPasskeys.$inferSelect) => ({
  id: p.id,
  name: p.name,
  deviceType: p.deviceType,
  backedUp: p.backedUp,
  createdAt: p.createdAt.toISOString(),
  lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
});

/** Passkey management for the signed-in user (`/api/me/passkeys`). */
export function passkeyManagementRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['passkeys'];
    const { rpId, rpName, origins } = ctx.config.webauthn;

    app.get(
      '/',
      { schema: { tags, summary: "Mes clés d'accès", response: { 200: z.array(passkeySchema) } } },
      async (req) => {
        const rows = await ctx.db
          .select()
          .from(userPasskeys)
          .where(eq(userPasskeys.userId, requireAuth(req).userId))
          .orderBy(asc(userPasskeys.createdAt));
        return rows.map(toPasskeyDto);
      },
    );

    app.post(
      '/registration/options',
      {
        schema: {
          tags,
          summary: "Options d'enregistrement WebAuthn",
          body: confirmPasswordBody,
          response: { 200: webauthnJson },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const [user] = await ctx.db.select().from(users).where(eq(users.id, userId));
        if (!user) throw unauthorized();
        await confirmPassword(ctx, user, req.body?.password);
        const existing = await ctx.db
          .select()
          .from(userPasskeys)
          .where(eq(userPasskeys.userId, userId));
        const options = await generateRegistrationOptions({
          rpName,
          rpID: rpId,
          userName: user!.email,
          userDisplayName: user!.name,
          userID: new TextEncoder().encode(user!.id),
          attestationType: 'none',
          excludeCredentials: existing.map((p) => ({
            id: p.credentialId,
            transports: p.transports,
          })),
          // A passkey replaces the password and the second factor: the key must check who holds it
          // (PIN, fingerprint, face). Phones and computers always do; a bare security key asks for
          // its PIN, or to choose one.
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        });
        await ctx.redis.set(`webauthn:reg:${userId}`, options.challenge, 'EX', CHALLENGE_TTL);
        return options as unknown as Record<string, unknown>;
      },
    );

    app.post(
      '/registration/verify',
      {
        schema: {
          tags,
          summary: "Enregistrer une clé d'accès",
          body: passkeyRegisterBody,
          response: { 201: passkeySchema, 400: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const challenge = await ctx.redis.getdel(`webauthn:reg:${userId}`);
        if (!challenge) throw badRequest('Demande expirée, recommencez', 'WEBAUTHN_EXPIRED');
        let verification;
        try {
          verification = await verifyRegistrationResponse({
            response: req.body.response as unknown as RegistrationResponseJSON,
            expectedChallenge: challenge,
            expectedOrigin: origins,
            expectedRPID: rpId,
            requireUserVerification: true,
          });
        } catch (err) {
          req.log.info({ err }, 'passkey registration rejected');
          throw badRequest("La clé d'accès n'a pas pu être vérifiée", 'WEBAUTHN_INVALID');
        }
        if (!verification.verified)
          throw badRequest("La clé d'accès n'a pas pu être vérifiée", 'WEBAUTHN_INVALID');
        const info = verification.registrationInfo;
        const [row] = await ctx.db
          .insert(userPasskeys)
          .values({
            userId,
            credentialId: info.credential.id,
            publicKey: Buffer.from(info.credential.publicKey),
            counter: info.credential.counter,
            transports: info.credential.transports ?? [],
            deviceType: info.credentialDeviceType,
            backedUp: info.credentialBackedUp,
            name: req.body.name ?? "Clé d'accès",
          })
          .onConflictDoNothing()
          .returning();
        if (!row) throw badRequest('Cette clé est déjà enregistrée', 'WEBAUTHN_DUPLICATE');
        const [user] = await ctx.db.select().from(users).where(eq(users.id, userId));
        await sendSecurityAlert(ctx, user!, 'passkey_added', row.name);
        reply.code(201);
        return toPasskeyDto(row);
      },
    );

    app.patch(
      '/:id',
      {
        schema: {
          tags,
          summary: 'Renommer',
          params: idParams,
          body: renamePasskeyBody,
          response: { 200: passkeySchema, 404: errorResponse },
        },
      },
      async (req) => {
        const [row] = await ctx.db
          .update(userPasskeys)
          .set({ name: req.body.name })
          .where(
            and(
              eq(userPasskeys.id, req.params.id),
              eq(userPasskeys.userId, requireAuth(req).userId),
            ),
          )
          .returning();
        if (!row) throw notFound("Clé d'accès introuvable");
        return toPasskeyDto(row);
      },
    );

    app.delete(
      '/:id',
      {
        schema: {
          tags,
          summary: 'Supprimer',
          params: idParams,
          response: { 204: noContent, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const deleted = await ctx.db
          .delete(userPasskeys)
          .where(
            and(
              eq(userPasskeys.id, req.params.id),
              eq(userPasskeys.userId, requireAuth(req).userId),
            ),
          )
          .returning({ id: userPasskeys.id });
        if (deleted.length === 0) throw notFound("Clé d'accès introuvable");
        reply.code(204).send(null);
      },
    );
  };
}

/** Passwordless login with a discoverable credential (`/api/auth/passkey`). */
export function passkeyLoginRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    const tags = ['auth'];
    const { rpId, origins } = ctx.config.webauthn;
    const limit = {
      rateLimit: { max: ctx.config.RATE_LIMIT_AUTH_PER_MINUTE, timeWindow: '1 minute' },
    };

    app.post(
      '/options',
      {
        config: limit,
        schema: {
          tags,
          summary: "Défi de connexion par clé d'accès",
          response: { 200: passkeyLoginOptionsResponse },
        },
      },
      async () => {
        const options = await generateAuthenticationOptions({
          rpID: rpId,
          userVerification: 'required',
        });
        const challengeId = randomToken(18);
        await ctx.redis.set(`webauthn:auth:${challengeId}`, options.challenge, 'EX', CHALLENGE_TTL);
        return { challengeId, options: options as unknown as Record<string, unknown> };
      },
    );

    app.post(
      '/verify',
      {
        config: limit,
        schema: {
          tags,
          summary: "Connexion par clé d'accès (remplace mot de passe + 2FA)",
          body: passkeyLoginBody,
          response: { 200: authTokensResponse, 401: errorResponse, 403: errorResponse },
        },
      },
      async (req, reply) => {
        const challenge = await ctx.redis.getdel(`webauthn:auth:${req.body.challengeId}`);
        if (!challenge) throw unauthorized('Demande expirée, recommencez', 'WEBAUTHN_EXPIRED');
        const response = req.body.response as unknown as AuthenticationResponseJSON;
        const fail = () => unauthorized("Clé d'accès non reconnue", 'WEBAUTHN_INVALID');
        if (typeof response.id !== 'string') throw fail();

        const [found] = await ctx.db
          .select({ passkey: userPasskeys, user: users })
          .from(userPasskeys)
          .innerJoin(users, eq(users.id, userPasskeys.userId))
          .where(eq(userPasskeys.credentialId, response.id));
        if (!found) throw fail();

        let verification;
        try {
          verification = await verifyAuthenticationResponse({
            response,
            expectedChallenge: challenge,
            expectedOrigin: origins,
            expectedRPID: rpId,
            credential: {
              id: found.passkey.credentialId,
              publicKey: new Uint8Array(found.passkey.publicKey),
              counter: found.passkey.counter,
              transports: found.passkey.transports as never,
            },
            requireUserVerification: true,
          });
        } catch (err) {
          req.log.info({ err }, 'passkey authentication rejected');
          throw fail();
        }
        if (!verification.verified) throw fail();
        if (found.user.disabledAt) throw forbidden('Ce compte est désactivé', 'ACCOUNT_DISABLED');

        await ctx.db
          .update(userPasskeys)
          .set({
            counter: verification.authenticationInfo.newCounter,
            backedUp: verification.authenticationInfo.credentialBackedUp,
            lastUsedAt: new Date(),
          })
          .where(eq(userPasskeys.id, found.passkey.id));
        const device = req.body.device ?? defaultDevice;
        return authResponse(
          ctx,
          reply,
          found.user,
          device,
          await issueSession(ctx, found.user, device, req),
        );
      },
    );
  };
}
