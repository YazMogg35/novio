import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { notifications, pages, users } from '@novio/db';
import { markReadBody, notificationsQuery, notificationsResponse } from '@novio/shared';
import type { AppContext } from '../context';
import { noContent } from '../lib/schemas';
import { requireAuth } from '../plugins/auth';

export function notificationRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['notifications'];

    app.get(
      '/',
      {
        schema: {
          tags,
          summary: 'Mes notifications (50 dernières) et nombre de non lues',
          querystring: notificationsQuery,
          response: { 200: notificationsResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const mine = and(
          eq(notifications.userId, userId),
          eq(notifications.workspaceId, req.query.workspaceId),
        );
        const actor = alias(users, 'actor');
        const rows = await ctx.db
          .select({ n: notifications, page: pages, actor })
          .from(notifications)
          .leftJoin(pages, eq(pages.id, notifications.pageId))
          .leftJoin(actor, eq(actor.id, notifications.actorId))
          // Hide notifications about pages the user can no longer see.
          .where(
            and(
              mine,
              sql`(${notifications.pageId} IS NULL OR page_access(${notifications.pageId}, ${userId}) IS NOT NULL)`,
            ),
          )
          .orderBy(desc(notifications.createdAt))
          .limit(50);
        const unread = await ctx.db.$count(notifications, and(mine, isNull(notifications.readAt)));
        return {
          unread,
          items: rows.map(({ n, page, actor: a }) => ({
            id: n.id,
            type: n.type === 'share' ? ('share' as const) : ('mention' as const),
            workspaceId: n.workspaceId,
            page:
              page && !page.deletedAt ? { id: page.id, title: page.title, icon: page.icon } : null,
            actor: a ? { id: a.id, name: a.name } : null,
            read: n.readAt !== null,
            createdAt: n.createdAt.toISOString(),
          })),
        };
      },
    );

    app.post(
      '/read',
      {
        schema: {
          tags,
          summary: 'Marquer comme lues',
          body: markReadBody,
          response: { 204: noContent },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        await ctx.db
          .update(notifications)
          .set({ readAt: new Date() })
          .where(
            and(
              eq(notifications.userId, userId),
              eq(notifications.workspaceId, req.body.workspaceId),
              isNull(notifications.readAt),
              req.body.ids ? inArray(notifications.id, req.body.ids) : undefined,
            ),
          );
        reply.code(204).send(null);
      },
    );
  };
}
