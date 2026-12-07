import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import * as Y from 'yjs';
import { z } from 'zod';
import { pageContents, pageVersions, pages, users } from '@novio/db';
import {
  errorResponse,
  idParams,
  PAGE_FRAGMENT,
  versionDetailSchema,
  versionParams,
  versionSummarySchema,
} from '@novio/shared';
import { extractContent } from '../../collab/extract';
import type { AppContext } from '../../context';
import { AppError, notFound } from '../../lib/errors';
import { flushPages, publishWorkspaceEvent, requestCollab } from '../../lib/events';
import { noContent } from '../../lib/schemas';
import { requireAuth } from '../../plugins/auth';
import { saveProjections } from './projections';
import { loadPage } from './service';

const PREVIEW_LENGTH = 160;

export function versionRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['versions'];

    const summary = (
      v: typeof pageVersions.$inferSelect,
      author: { id: string; name: string } | null,
    ) => ({
      id: v.id,
      title: v.title,
      reason: v.reason,
      author,
      preview: v.contentText.replace(/\s+/g, ' ').slice(0, PREVIEW_LENGTH),
      createdAt: v.createdAt.toISOString(),
    });

    app.get(
      '/:id/versions',
      {
        schema: {
          tags,
          summary: 'Historique des versions (200 dernières)',
          params: idParams,
          response: { 200: z.array(versionSummarySchema) },
        },
      },
      async (req) => {
        const { page } = await loadPage(ctx.db, req.params.id, requireAuth(req).userId);
        const rows = await ctx.db
          .select({ v: pageVersions, author: { id: users.id, name: users.name } })
          .from(pageVersions)
          .leftJoin(users, eq(users.id, pageVersions.createdBy))
          .where(eq(pageVersions.pageId, page.id))
          .orderBy(desc(pageVersions.createdAt))
          .limit(200);
        return rows.map(({ v, author }) => summary(v, author?.id ? author : null));
      },
    );

    app.get(
      '/:id/versions/:versionId',
      {
        schema: {
          tags,
          summary: 'Contenu d’une version',
          params: versionParams,
          response: { 200: versionDetailSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const { page } = await loadPage(ctx.db, req.params.id, requireAuth(req).userId);
        const [row] = await ctx.db
          .select({ v: pageVersions, author: { id: users.id, name: users.name } })
          .from(pageVersions)
          .leftJoin(users, eq(users.id, pageVersions.createdBy))
          .where(and(eq(pageVersions.id, req.params.versionId), eq(pageVersions.pageId, page.id)));
        if (!row) throw notFound('Version introuvable');
        return {
          ...summary(row.v, row.author?.id ? row.author : null),
          ydoc: row.v.ydoc.toString('base64'),
        };
      },
    );

    app.post(
      '/:id/versions/:versionId/restore',
      {
        schema: {
          tags,
          summary: 'Restaurer une version (l’état actuel est conservé dans l’historique)',
          params: versionParams,
          response: { 204: noContent, 404: errorResponse, 423: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { page } = await loadPage(ctx.db, req.params.id, userId, { edit: true });
        if (page.locked) throw new AppError(423, 'PAGE_LOCKED', 'Cette page est verrouillée');
        const [version] = await ctx.db
          .select()
          .from(pageVersions)
          .where(and(eq(pageVersions.id, req.params.versionId), eq(pageVersions.pageId, page.id)));
        if (!version) throw notFound('Version introuvable');

        await flushPages(ctx.redis, [page.id]);
        const result = await requestCollab(ctx.redis, (replyKey) => ({
          type: 'restore',
          pageIds: [page.id],
          versionId: version.id,
          userId,
          replyKey,
        }));
        if (result === null) {
          // No collaboration server running: nobody has the document open, write it directly.
          await restoreDirectly(ctx, page, version, userId);
        } else if (result !== 'ok') {
          throw new AppError(500, 'RESTORE_FAILED', 'La restauration a échoué');
        }
        if (version.title !== page.title) {
          await ctx.db
            .update(pages)
            .set({ title: version.title, lastEditedBy: userId })
            .where(eq(pages.id, page.id));
        }
        await publishWorkspaceEvent(ctx.redis, page.workspaceId, {
          type: 'pages-changed',
          pageIds: [page.id],
        });
        reply.code(204).send(null);
      },
    );
  };
}

async function restoreDirectly(
  ctx: AppContext,
  page: { id: string; workspaceId: string; title: string },
  version: typeof pageVersions.$inferSelect,
  userId: string,
) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(version.ydoc));
  await ctx.db.transaction(async (tx) => {
    const [current] = await tx.select().from(pageContents).where(eq(pageContents.pageId, page.id));
    if (current?.ydoc) {
      await tx.insert(pageVersions).values({
        pageId: page.id,
        ydoc: current.ydoc,
        title: page.title,
        contentText: current.contentText,
        fileIds: current.fileIds ?? [],
        reason: 'restore',
        createdBy: userId,
      });
    }
    await saveProjections(
      tx,
      page,
      extractContent(doc.getXmlFragment(PAGE_FRAGMENT)),
      version.ydoc,
    );
  });
  doc.destroy();
}
