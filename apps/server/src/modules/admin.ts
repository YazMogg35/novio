import { and, asc, eq, isNull, ne } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { recoveryCodes, sessions, users } from '@novio/db';
import {
  adminUserSchema,
  errorResponse,
  idParams,
  adminSettingsSchema,
  type InstanceSettings,
  mailStatusSchema,
  testMailBody,
  updateAdminUserBody,
  updateInstanceSettingsBody,
} from '@novio/shared';
import type { AppContext } from '../context';
import { AppError, badRequest, notFound } from '../lib/errors';
import { mailTemplates } from '../lib/mail-templates';
import { noContent } from '../lib/schemas';
import { markSessionsRevoked, requireAuth } from '../plugins/auth';
import { sendSecurityAlert } from './notify';
import { getInstanceSettings, updateInstanceSettings } from './settings';

const toAdminUser = (u: typeof users.$inferSelect) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  instanceRole: u.instanceRole,
  totpEnabled: u.totpEnabledAt !== null,
  disabled: u.disabledAt !== null,
  createdAt: u.createdAt.toISOString(),
});

export function adminRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.requireAdmin);
    const tags = ['admin'];
    const withServerOptions = (settings: InstanceSettings) => ({
      ...settings,
      apiDocs: ctx.config.SWAGGER_ENABLED,
    });

    app.get(
      '/settings',
      {
        schema: {
          tags,
          summary: "Paramètres de l'instance",
          response: { 200: adminSettingsSchema },
        },
      },
      async () => withServerOptions(await getInstanceSettings(ctx)),
    );

    app.patch(
      '/settings',
      {
        schema: {
          tags,
          body: updateInstanceSettingsBody,
          response: { 200: adminSettingsSchema },
        },
      },
      async (req) => withServerOptions(await updateInstanceSettings(ctx, req.body)),
    );

    app.get(
      '/mail',
      { schema: { tags, summary: 'Configuration SMTP', response: { 200: mailStatusSchema } } },
      () => ({
        enabled: ctx.config.mailEnabled,
        host: ctx.config.SMTP_HOST ? `${ctx.config.SMTP_HOST}:${ctx.config.SMTP_PORT}` : null,
        from: ctx.config.mailEnabled ? ctx.config.SMTP_FROM : null,
      }),
    );

    app.post(
      '/mail/test',
      {
        schema: {
          tags,
          summary: "Envoyer un e-mail de test (directement, sans file d'attente)",
          body: testMailBody,
          response: { 204: noContent, 502: errorResponse, 503: errorResponse },
        },
      },
      async (req, reply) => {
        if (!ctx.smtp) {
          throw new AppError(
            503,
            'MAIL_DISABLED',
            "L'envoi d'e-mails n'est pas configuré (SMTP_HOST)",
          );
        }
        const [me] = await ctx.db
          .select()
          .from(users)
          .where(eq(users.id, requireAuth(req).userId));
        try {
          await ctx.smtp.send(mailTemplates.test(req.body.to ?? me!.email));
        } catch (err) {
          throw new AppError(502, 'SMTP_ERROR', `Échec de l'envoi : ${(err as Error).message}`);
        }
        reply.code(204).send(null);
      },
    );

    app.get(
      '/users',
      { schema: { tags, summary: 'Utilisateurs', response: { 200: z.array(adminUserSchema) } } },
      async () => {
        const rows = await ctx.db.select().from(users).orderBy(asc(users.createdAt));
        return rows.map(toAdminUser);
      },
    );

    app.post(
      '/users/:id/reset-2fa',
      {
        schema: {
          tags,
          summary: 'Désactiver la 2FA d’un compte (téléphone perdu, codes de secours épuisés)',
          description:
            'Le compte se connecte ensuite avec son seul mot de passe, et est prévenu par e-mail. Pour son propre compte : Paramètres › Sécurité (avec un code).',
          params: idParams,
          response: { 200: adminUserSchema, 400: errorResponse, 404: errorResponse },
        },
      },
      async (req) => {
        const me = requireAuth(req).userId;
        const [target] = await ctx.db.select().from(users).where(eq(users.id, req.params.id));
        if (!target) throw notFound('Utilisateur introuvable');
        // One's own second factor is only removed with a code: an administrator session left open
        // (or stolen) must not be enough.
        if (target.id === me)
          throw badRequest('Désactivez votre propre 2FA depuis Paramètres › Sécurité');
        if (!target.totpEnabledAt)
          throw badRequest("La double authentification n'est pas activée", 'TOTP_NOT_ENABLED');
        const updated = await ctx.db.transaction(async (tx) => {
          await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, target.id));
          const [row] = await tx
            .update(users)
            .set({ totpEnabledAt: null, totpSecretEnc: null })
            .where(eq(users.id, target.id))
            .returning();
          return row!;
        });
        req.log.warn({ adminId: me, userId: target.id }, 'two-factor reset by an administrator');
        await sendSecurityAlert(ctx, target, 'totp_disabled');
        return toAdminUser(updated);
      },
    );

    app.patch(
      '/users/:id',
      {
        schema: {
          tags,
          summary: 'Changer le rôle ou désactiver un compte',
          params: idParams,
          body: updateAdminUserBody,
          response: { 200: adminUserSchema, 400: errorResponse, 404: errorResponse },
        },
      },
      async (req) => {
        const me = requireAuth(req).userId;
        const [target] = await ctx.db.select().from(users).where(eq(users.id, req.params.id));
        if (!target) throw notFound('Utilisateur introuvable');
        const demoting = req.body.instanceRole === 'member' && target.instanceRole === 'admin';
        if (target.id === me && (demoting || req.body.disabled)) {
          throw badRequest(
            'Vous ne pouvez pas retirer vos propres droits ni désactiver votre compte',
          );
        }
        if (demoting || (req.body.disabled && target.instanceRole === 'admin')) {
          const others = await ctx.db.$count(
            users,
            and(eq(users.instanceRole, 'admin'), isNull(users.disabledAt), ne(users.id, target.id)),
          );
          if (others === 0) throw badRequest('Il doit rester au moins un administrateur actif');
        }
        // Nothing to change: the account as it is.
        const [updated] =
          req.body.instanceRole === undefined && req.body.disabled === undefined
            ? [target]
            : await ctx.db
                .update(users)
                .set({
                  instanceRole: req.body.instanceRole,
                  disabledAt:
                    req.body.disabled === undefined
                      ? undefined
                      : req.body.disabled
                        ? new Date()
                        : null,
                })
                .where(eq(users.id, target.id))
                .returning();
        if (req.body.disabled || demoting) {
          // Force re-authentication so the new role / disabled state applies immediately.
          const revoked = await ctx.db
            .update(sessions)
            .set({ revokedAt: new Date() })
            .where(and(eq(sessions.userId, target.id), isNull(sessions.revokedAt)))
            .returning({ id: sessions.id });
          await markSessionsRevoked(
            ctx,
            revoked.map((r) => r.id),
          );
        }
        return toAdminUser(updated!);
      },
    );
  };
}
