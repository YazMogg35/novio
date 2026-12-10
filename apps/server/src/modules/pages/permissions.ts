import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { pagePermissions, users, workspaceInvites, workspaceMembers } from '@novio/db';
import {
  errorResponse,
  idParams,
  pagePermissionSchema,
  permissionParams,
  sharePageBody,
  shareResultSchema,
  updatePermissionBody,
} from '@novio/shared';
import type { AppContext } from '../../context';
import { randomToken, sha256 } from '../../lib/crypto';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { publishPageEvent, publishUserEvent, publishWorkspaceEvent } from '../../lib/events';
import { mailLang, mailTemplates } from '../../lib/mail-templates';
import { noContent } from '../../lib/schemas';
import { requireAuth } from '../../plugins/auth';
import { notifyUsers } from '../notify-users';
import { assertMayInvite } from '../workspaces/service';
import { ancestors, canEdit, loadPage, subtreeIds } from './service';

const INVITE_TTL_DAYS = 7;

/** Sharing a page (and its sub-pages) with specific people: `/api/pages/:id/permissions`. */
export function pagePermissionRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['sharing'];
    /** Sub-pages inherit a share: documents open in real time under the page re-authenticate. */
    const accessChanged = async (pageId: string) =>
      publishPageEvent(ctx.redis, {
        type: 'access-changed',
        pageIds: await subtreeIds(ctx.db, pageId),
      });

    /** Only members (not guests) with edit access manage sharing. */
    const loadForSharing = async (pageId: string, userId: string) => {
      const loaded = await loadPage(ctx.db, pageId, userId, { edit: true });
      if (!canEdit(loaded.role)) throw forbidden('Les invités ne peuvent pas partager de page');
      return loaded;
    };

    app.get(
      '/:id/permissions',
      {
        schema: {
          tags,
          summary: 'Personnes ayant un accès explicite (sur la page ou hérité d’une page parente)',
          params: idParams,
          response: { 200: z.array(pagePermissionSchema), 404: errorResponse },
        },
      },
      async (req) => {
        const { page } = await loadPage(ctx.db, req.params.id, requireAuth(req).userId);
        const chain = [...(await ancestors(ctx.db, page.id)).map((a) => a.id), page.id];
        const rows = await ctx.db
          .select({ p: pagePermissions, u: users })
          .from(pagePermissions)
          .innerJoin(users, eq(users.id, pagePermissions.userId))
          .where(inArray(pagePermissions.pageId, chain));
        // One line per person: the closest grant wins (direct grants override inherited ones).
        const byUser = new Map<string, (typeof rows)[number]>();
        for (const id of chain) {
          for (const r of rows.filter((x) => x.p.pageId === id)) byUser.set(r.u.id, r);
        }
        return [...byUser.values()].map(({ p, u }) => ({
          userId: u.id,
          name: u.name,
          email: u.email,
          role: p.role,
          inherited: p.pageId !== page.id,
          createdAt: p.createdAt.toISOString(),
        }));
      },
    );

    app.post(
      '/:id/permissions',
      {
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
        schema: {
          tags,
          summary: 'Partager la page avec une personne (compte existant ou invitation par e-mail)',
          description:
            "Une personne qui n'est pas membre de l'espace y est ajoutée comme invitée : elle ne voit que les pages partagées avec elle.",
          params: idParams,
          body: sharePageBody,
          response: { 200: shareResultSchema, 400: errorResponse, 403: errorResponse },
        },
      },
      async (req) => {
        const auth = requireAuth(req);
        const me = auth.userId;
        const { page } = await loadForSharing(req.params.id, me);
        const { email, role } = req.body;
        const [target] = await ctx.db.select().from(users).where(eq(users.email, email));

        if (target) {
          if (target.id === me) throw badRequest('Vous avez déjà accès à cette page');
          if (target.disabledAt) throw badRequest('Ce compte est désactivé');
          await ctx.db.transaction(async (tx) => {
            await tx
              .insert(workspaceMembers)
              .values({ workspaceId: page.workspaceId, userId: target.id, role: 'guest' })
              .onConflictDoNothing();
            await tx
              .insert(pagePermissions)
              .values({ pageId: page.id, userId: target.id, role, grantedBy: me })
              .onConflictDoUpdate({
                target: [pagePermissions.pageId, pagePermissions.userId],
                set: { role, grantedBy: me },
              });
          });
          await accessChanged(page.id);
          await publishWorkspaceEvent(ctx.redis, page.workspaceId, {
            type: 'pages-changed',
            pageIds: [page.id],
          });
          await publishUserEvent(ctx.redis, [target.id], { type: 'workspaces-changed' });
          await notifyUsers(ctx, {
            type: 'share',
            pageId: page.id,
            actorId: me,
            userIds: [target.id],
            edit: role === 'edit',
          });
          return { status: 'granted' as const, emailSent: ctx.mailer.enabled };
        }

        // No account yet: a guest invitation that grants the page once accepted.
        await assertMayInvite(ctx, auth, email);
        const token = randomToken(24);
        await ctx.db.insert(workspaceInvites).values({
          workspaceId: page.workspaceId,
          email,
          role: 'guest',
          tokenHash: sha256(token),
          invitedBy: me,
          pageId: page.id,
          pageRole: role,
          expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000),
        });
        const inviteUrl = `${ctx.config.PUBLIC_URL}/invite/${token}`;
        let emailSent = false;
        if (ctx.mailer.enabled) {
          const [actor] = await ctx.db.select().from(users).where(eq(users.id, me));
          await ctx.mailer
            .send(
              mailTemplates.pageShared(mailLang(actor?.locale), email, ctx.config.PUBLIC_URL, {
                actor: actor?.name ?? 'Quelqu’un',
                page: page.title || 'Sans titre',
                url: inviteUrl,
                edit: role === 'edit',
              }),
            )
            .then(() => (emailSent = true))
            .catch((err: unknown) => req.log.error({ err }, 'share e-mail not queued'));
        }
        return { status: 'invited' as const, inviteUrl, emailSent };
      },
    );

    app.patch(
      '/:id/permissions/:userId',
      {
        schema: {
          tags,
          summary: 'Changer le niveau d’accès',
          params: permissionParams,
          body: updatePermissionBody,
          response: { 204: noContent, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const { page } = await loadForSharing(req.params.id, requireAuth(req).userId);
        const updated = await ctx.db
          .update(pagePermissions)
          .set({ role: req.body.role })
          .where(
            and(eq(pagePermissions.pageId, page.id), eq(pagePermissions.userId, req.params.userId)),
          )
          .returning();
        if (updated.length === 0)
          throw notFound('Partage introuvable (peut-être hérité d’une page parente)');
        await accessChanged(page.id);
        await publishWorkspaceEvent(ctx.redis, page.workspaceId, {
          type: 'pages-changed',
          pageIds: [page.id],
        });
        reply.code(204).send(null);
      },
    );

    app.delete(
      '/:id/permissions/:userId',
      {
        schema: {
          tags,
          summary: 'Retirer l’accès',
          params: permissionParams,
          response: { 204: noContent, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const { page } = await loadForSharing(req.params.id, requireAuth(req).userId);
        const deleted = await ctx.db
          .delete(pagePermissions)
          .where(
            and(eq(pagePermissions.pageId, page.id), eq(pagePermissions.userId, req.params.userId)),
          )
          .returning();
        if (deleted.length === 0)
          throw notFound('Partage introuvable (peut-être hérité d’une page parente)');
        await accessChanged(page.id);
        await publishWorkspaceEvent(ctx.redis, page.workspaceId, {
          type: 'pages-changed',
          pageIds: [page.id],
        });
        reply.code(204).send(null);
      },
    );
  };
}

/** Grants the page attached to an accepted guest invitation, if any. */
export async function grantInvitePage(
  db: AppContext['db'] | Parameters<Parameters<AppContext['db']['transaction']>[0]>[0],
  invite: { pageId: string | null; pageRole: string | null; invitedBy: string | null },
  userId: string,
) {
  if (!invite.pageId) return;
  await db
    .insert(pagePermissions)
    .values({
      pageId: invite.pageId,
      userId,
      role: invite.pageRole === 'edit' ? 'edit' : 'read',
      grantedBy: invite.invitedBy,
    })
    .onConflictDoNothing();
}
