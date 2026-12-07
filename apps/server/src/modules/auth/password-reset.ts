import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { sessions, users } from '@novio/db';
import { errorResponse, forgotPasswordBody, resetPasswordBody } from '@novio/shared';
import type { AppContext } from '../../context';
import { randomToken, sha256 } from '../../lib/crypto';
import { AppError, badRequest } from '../../lib/errors';
import { mailLang, mailTemplates } from '../../lib/mail-templates';
import { hashPassword } from '../../lib/password';
import { noContent } from '../../lib/schemas';
import { markSessionsRevoked } from '../../plugins/auth';
import { sendSecurityAlert } from '../notify';
import { clearFailures, findUserByEmail } from './service';

const RESET_TTL = 3600;
const resetKey = (token: string) => `pwreset:${sha256(token)}`;

export function passwordResetRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    const tags = ['auth'];
    const limit = {
      rateLimit: { max: ctx.config.RATE_LIMIT_AUTH_PER_MINUTE, timeWindow: '1 minute' },
    };
    const requireMail = () => {
      if (!ctx.mailer.enabled)
        throw new AppError(
          503,
          'MAIL_DISABLED',
          "L'envoi d'e-mails n'est pas configuré sur ce serveur",
        );
    };

    app.post(
      '/forgot',
      {
        config: limit,
        schema: {
          tags,
          summary: 'Demander un lien de réinitialisation',
          description: "Répond toujours 204 (sans révéler si l'adresse existe).",
          body: forgotPasswordBody,
          response: { 204: noContent, 503: errorResponse },
        },
      },
      async (req, reply) => {
        requireMail();
        const user = await findUserByEmail(ctx, req.body.email);
        if (user && !user.disabledAt) {
          const token = randomToken(32);
          await ctx.redis.set(resetKey(token), user.id, 'EX', RESET_TTL);
          const url = `${ctx.config.PUBLIC_URL}/reset-password?token=${encodeURIComponent(token)}`;
          await ctx.mailer.send(
            mailTemplates.passwordReset(mailLang(user.locale), user.email, ctx.config.PUBLIC_URL, {
              name: user.name,
              url,
            }),
          );
        }
        reply.code(204).send(null);
      },
    );

    app.post(
      '/reset',
      {
        config: limit,
        schema: {
          tags,
          summary: 'Définir un nouveau mot de passe (déconnecte tous les appareils)',
          body: resetPasswordBody,
          response: { 204: noContent, 400: errorResponse },
        },
      },
      async (req, reply) => {
        const userId = await ctx.redis.getdel(resetKey(req.body.token));
        if (!userId) throw badRequest('Lien invalide ou expiré', 'INVALID_RESET_TOKEN');
        const [user] = await ctx.db
          .update(users)
          .set({ passwordHash: await hashPassword(req.body.password) })
          .where(eq(users.id, userId))
          .returning();
        if (!user) throw badRequest('Lien invalide ou expiré', 'INVALID_RESET_TOKEN');
        const revoked = await ctx.db
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
          .returning({ id: sessions.id });
        await markSessionsRevoked(
          ctx,
          revoked.map((r) => r.id),
        );
        await clearFailures(ctx, user.email);
        await sendSecurityAlert(ctx, user, 'password');
        reply.code(204).send(null);
      },
    );
  };
}
