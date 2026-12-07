import { and, asc, eq, isNull, ne } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sessions, users } from '@novio/db';
import {
  adminUserSchema,
  errorResponse,
  idParams,
  instanceSettingsSchema,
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

    app.get(
      '/settings',
      {
        schema: {
          tags,
          summary: "Paramètres de l'instance",
          response: { 200: instanceSettingsSchema },
        },
      },
      () => getInstanceSettings(ctx),
    );

    app.patch(
      '/settings',
      {
        schema: {
          tags,
          body: updateInstanceSettingsBody,
          response: { 200: instanceSettingsSchema },
        },
      },
      (req) => updateInstanceSettings(ctx, req.body),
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
        const [updated] = await ctx.db
          .update(users)
          .set({
            instanceRole: req.body.instanceRole,
            disabledAt:
              req.body.disabled === undefined ? undefined : req.body.disabled ? new Date() : null,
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
