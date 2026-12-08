// Library ("Toutes les pages"): the workspace's pages by tab (shared, recent, favorites, shared
// through a public link or with people, private, meeting notes) with their location, author and last visit.
import { and, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { pageFavorites, pagePermissions, pages, pageVisits, publicLinks, users } from '@novio/db';
import { errorResponse, idParams, libraryQuery, libraryRowSchema } from '@novio/shared';
import type { AppContext } from '../context';
import { badRequest } from '../lib/errors';
import { noContent } from '../lib/schemas';
import { requireAuth } from '../plugins/auth';
import { loadPage, visibleTo } from './pages/service';
import { getMemberRole } from './workspaces/service';

const RECENT_LIMIT = 100;

export function libraryRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['pages'];

    app.get(
      '/workspaces/:workspaceId/library',
      {
        schema: {
          tags,
          summary: 'Bibliothèque : pages d’un onglet (récentes, favoris, partagées, privées…)',
          params: z.object({ workspaceId: z.uuid() }),
          querystring: libraryQuery,
          response: { 200: z.array(libraryRowSchema), 400: errorResponse, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { workspaceId } = req.params;
        const { view, parentId } = req.query;
        await getMemberRole(ctx.db, workspaceId, userId);
        if (view === 'children' && !parentId)
          throw badRequest('parentId requis', 'PARENT_REQUIRED');

        const parent = alias(pages, 'parent');
        const meetingsFolder = alias(pages, 'meetings_folder');
        const conditions: SQL[] = [
          eq(pages.workspaceId, workspaceId),
          isNull(pages.deletedAt),
          visibleTo(userId),
        ];
        let order: SQL = sql`lower(${pages.title}) asc`;
        switch (view) {
          case 'team':
            conditions.push(isNull(pages.parentId), eq(pages.visibility, 'workspace'));
            break;
          case 'private':
            conditions.push(
              isNull(pages.parentId),
              eq(pages.visibility, 'private'),
              eq(pages.ownerId, userId),
            );
            break;
          case 'favorites':
            conditions.push(
              sql`exists (select 1 from ${pageFavorites} where ${pageFavorites.pageId} = ${pages.id} and ${pageFavorites.userId} = ${userId})`,
            );
            break;
          case 'shared':
            // Pages shared through a public link or with specific people (with me, or by me).
            conditions.push(
              sql`(exists (select 1 from ${pagePermissions} where ${pagePermissions.pageId} = ${pages.id})
                or exists (select 1 from ${publicLinks} where ${publicLinks.pageId} = ${pages.id}))`,
            );
            break;
          case 'recent':
            conditions.push(sql`${pageVisits.visitedAt} is not null`);
            order = desc(pageVisits.visitedAt);
            break;
          case 'meetings':
            conditions.push(
              inArray(
                pages.parentId,
                ctx.db
                  .select({ id: meetingsFolder.id })
                  .from(meetingsFolder)
                  .where(
                    and(
                      eq(meetingsFolder.workspaceId, workspaceId),
                      eq(meetingsFolder.systemRole, 'meetings'),
                      isNull(meetingsFolder.deletedAt),
                    ),
                  ),
              ),
            );
            order = desc(pages.createdAt);
            break;
          case 'children':
            conditions.push(eq(pages.parentId, parentId!), sql`${pages.kind} <> 'db_row'`);
            order = sql`${pages.position} collate "C" asc`;
            break;
        }
        if (view !== 'children' && view !== 'recent' && view !== 'favorites')
          conditions.push(sql`${pages.kind} <> 'db_row'`, eq(pages.isTemplate, false));

        const rows = await ctx.db
          .select({
            id: pages.id,
            title: pages.title,
            icon: pages.icon,
            kind: pages.kind,
            parentId: pages.parentId,
            visibility: pages.visibility,
            createdAt: pages.createdAt,
            updatedAt: pages.updatedAt,
            creatorId: users.id,
            creatorName: users.name,
            parentTitle: parent.title,
            parentIcon: parent.icon,
            parentKind: parent.kind,
            visitedAt: pageVisits.visitedAt,
            sharing:
              view === 'shared'
                ? sql<{
                    publicLink: boolean;
                    people: { id: string; name: string }[];
                  }>`json_build_object(
                    'publicLink', exists (select 1 from ${publicLinks} where ${publicLinks.pageId} = ${pages.id}),
                    'people', coalesce((
                      select json_agg(json_build_object('id', u.id, 'name', u.name) order by lower(u.name))
                      from ${pagePermissions} pp join ${users} u on u.id = pp.user_id
                      where pp.page_id = ${pages.id}
                    ), '[]'::json)
                  )`
                : sql<null>`null`,
            childCount: sql<number>`(
              select count(*)::int from pages c
              where c.parent_id = ${pages.id} and c.deleted_at is null and c.kind <> 'db_row'
                and page_access(c.id, ${userId}) is not null
            )`,
          })
          .from(pages)
          .leftJoin(users, eq(users.id, pages.createdBy))
          .leftJoin(parent, and(eq(parent.id, pages.parentId), isNull(parent.deletedAt)))
          .leftJoin(pageVisits, and(eq(pageVisits.pageId, pages.id), eq(pageVisits.userId, userId)))
          .where(and(...conditions))
          .orderBy(order)
          .limit(view === 'recent' ? RECENT_LIMIT : 2000);

        return rows.map((r) => ({
          id: r.id,
          title: r.title,
          icon: r.icon,
          kind: r.kind,
          parentId: r.parentId,
          createdBy: r.creatorId ? { id: r.creatorId, name: r.creatorName ?? '' } : null,
          location:
            r.parentId && r.parentTitle !== null
              ? {
                  type: 'page' as const,
                  pageId: r.parentId,
                  title: r.parentTitle,
                  icon: r.parentIcon,
                  kind: r.parentKind,
                }
              : {
                  type:
                    r.visibility === 'workspace' ? ('workspace' as const) : ('private' as const),
                  pageId: null,
                  title: '',
                  icon: null,
                  kind: null,
                },
          childCount: r.childCount,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
          visitedAt: r.visitedAt?.toISOString() ?? null,
          sharing: r.sharing,
        }));
      },
    );

    app.post(
      '/pages/:id/visit',
      {
        config: { rateLimit: { max: 240, timeWindow: '1 minute' } },
        schema: {
          tags,
          summary: 'Noter l’ouverture d’une page (« Récentes », dernière visite)',
          params: idParams,
          response: { 204: noContent, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { page } = await loadPage(ctx.db, req.params.id, userId);
        await ctx.db
          .insert(pageVisits)
          .values({ userId, pageId: page.id })
          .onConflictDoUpdate({
            target: [pageVisits.userId, pageVisits.pageId],
            set: { visitedAt: new Date() },
          });
        reply.code(204).send(null);
      },
    );
  };
}
