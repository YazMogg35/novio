import * as Y from 'yjs';
import { extractContent } from '../../collab/extract';
import { getConverter } from '../../markdown/schema';
import { saveProjections } from './projections';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { files, pageContents, pageFavorites, pageLinks, pages } from '@novio/db';
import {
  backlinkSchema,
  createPageBody,
  errorResponse,
  favoriteSchema,
  idParams,
  movePageBody,
  PAGE_FRAGMENT,
  pageSchema,
  pageSummarySchema,
  positionAfter,
  trashedPageSchema,
  updatePageBody,
  instantiateTemplateBody,
  workspaceParams,
  type Page,
} from '@novio/shared';
import type { AppContext } from '../../context';
import { AppError, badRequest, forbidden, notFound } from '../../lib/errors';
import {
  flushPages,
  publishPageEvent,
  publishUserEvent,
  publishWorkspaceEvent,
} from '../../lib/events';
import { noContent } from '../../lib/schemas';
import { requireAuth } from '../../plugins/auth';
import { canReadFile } from '../files';
import { getMemberRole } from '../workspaces/service';
import { createDatabaseSchema } from '../databases';
import {
  ancestors,
  canEdit,
  duplicateSubtree,
  lastPosition,
  loadPage,
  pageAccess,
  positionFor,
  subtreeIds,
  toSummary,
  visibleTo,
  type PageRow,
} from './service';

export function pageRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['pages'];

    const pageDto = async (page: PageRow, userId: string): Promise<Page> => {
      const [fav] = await ctx.db
        .select({ pageId: pageFavorites.pageId })
        .from(pageFavorites)
        .where(and(eq(pageFavorites.userId, userId), eq(pageFavorites.pageId, page.id)));
      return {
        ...toSummary(page),
        coverFileId: page.coverFileId,
        coverOffset: page.coverOffset,
        fullWidth: page.fullWidth,
        width: page.width ?? null,
        createdBy: page.createdBy,
        lastEditedBy: page.lastEditedBy,
        createdAt: page.createdAt.toISOString(),
        deletedAt: page.deletedAt?.toISOString() ?? null,
        isFavorite: Boolean(fav),
        properties: page.properties ?? null,
        access: (await pageAccess(ctx.db, page.id, userId)) ?? 'read',
        breadcrumb: await ancestors(ctx.db, page.id),
      };
    };

    /** Live update for everyone viewing the workspace (see modules/realtime.ts). */
    const emit = (workspaceId: string, pageIds: string[]) =>
      publishWorkspaceEvent(ctx.redis, workspaceId, { type: 'pages-changed', pageIds });

    const isDatabase = async (id: string) => {
      const [p] = await ctx.db.select({ kind: pages.kind }).from(pages).where(eq(pages.id, id));
      return p?.kind === 'database';
    };

    const reload = async (id: string) => {
      const [p] = await ctx.db.select().from(pages).where(eq(pages.id, id));
      return p!;
    };

    // ---------------------------------------------------------------- workspace-scoped

    app.get(
      '/workspaces/:workspaceId/pages',
      {
        schema: {
          tags,
          summary: 'Arborescence des pages visibles (liste à plat, triée par position)',
          params: workspaceParams,
          response: { 200: z.array(pageSummarySchema) },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        await getMemberRole(ctx.db, req.params.workspaceId, userId);
        const rows = await ctx.db
          .select()
          .from(pages)
          .where(
            and(
              eq(pages.workspaceId, req.params.workspaceId),
              isNull(pages.deletedAt),
              visibleTo(userId),
            ),
          )
          .orderBy(asc(pages.position));
        return rows.map(toSummary);
      },
    );

    app.post(
      '/workspaces/:workspaceId/pages',
      {
        schema: {
          tags,
          summary: 'Créer une page',
          description:
            'Sans `parentId`, la page est créée à la racine dans la section indiquée par `visibility` (Privé par défaut). Une sous-page hérite de la visibilité de son parent.',
          params: workspaceParams,
          body: createPageBody,
          response: { 201: pageSchema, 403: errorResponse, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { workspaceId } = req.params;
        const role = await getMemberRole(ctx.db, workspaceId, userId);
        // Guests may only create sub-pages of pages shared with them in edit mode.
        if (!req.body.parentId && !canEdit(role)) throw forbidden('Accès en lecture seule');

        let visibility = req.body.visibility ?? 'private';
        let ownerId: string | null = visibility === 'private' ? userId : null;
        const parentId = req.body.parentId ?? null;
        let kind: PageRow['kind'] = req.body.kind ?? 'page';
        if (parentId) {
          const { page: parent } = await loadPage(ctx.db, parentId, userId, { edit: true });
          if (parent.workspaceId !== workspaceId) throw badRequest('Parent dans un autre espace');
          visibility = parent.visibility;
          ownerId = parent.ownerId;
          // A page created inside a database is one of its rows.
          if (parent.kind === 'database') {
            if (kind !== 'page')
              throw badRequest(
                'Une base de données ne peut contenir que des lignes',
                'INVALID_PARENT',
              );
            kind = 'db_row';
          }
        }

        const page = await ctx.db.transaction(async (tx) => {
          const position = positionAfter(await lastPosition(tx, workspaceId, parentId, userId));
          const [created] = await tx
            .insert(pages)
            .values({
              workspaceId,
              parentId,
              position,
              kind,
              title: req.body.title ?? '',
              icon: req.body.icon ?? null,
              visibility,
              ownerId,
              createdBy: userId,
              lastEditedBy: userId,
            })
            .returning();
          await tx.insert(pageContents).values({ pageId: created!.id });
          if (kind === 'database') await createDatabaseSchema(tx, created!.id);
          return created!;
        });
        if (req.body.markdown?.trim() && kind !== 'folder' && kind !== 'whiteboard') {
          // Converted with the server-side editor (same as the Markdown import).
          const blocks = await markdownToBlocksSimple(req.body.markdown);
          const doc = getConverter().blocksToYDoc(blocks as never, PAGE_FRAGMENT);
          await saveProjections(
            ctx.db,
            { id: page.id, workspaceId },
            extractContent(doc.getXmlFragment(PAGE_FRAGMENT)),
            Buffer.from(Y.encodeStateAsUpdate(doc)),
          );
          doc.destroy();
        }
        reply.code(201);
        await emit(page.workspaceId, [page.id, ...(page.parentId ? [page.parentId] : [])]);
        return pageDto(page, userId);
      },
    );

    app.get(
      '/workspaces/:workspaceId/trash',
      {
        schema: {
          tags,
          summary: 'Corbeille (pages supprimées, sans leurs sous-pages)',
          params: workspaceParams,
          response: { 200: z.array(trashedPageSchema) },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        await getMemberRole(ctx.db, req.params.workspaceId, userId);
        const parent = alias(pages, 'parent');
        const rows = await ctx.db
          .select({ p: pages })
          .from(pages)
          .leftJoin(parent, eq(parent.id, pages.parentId))
          .where(
            and(
              eq(pages.workspaceId, req.params.workspaceId),
              isNotNull(pages.deletedAt),
              visibleTo(userId),
              or(
                isNull(parent.id),
                isNull(parent.deletedAt),
                sql`${parent.deletedAt} <> ${pages.deletedAt}`,
              ),
            ),
          )
          .orderBy(desc(pages.deletedAt));
        return rows.map(({ p }) => ({ ...toSummary(p), deletedAt: p.deletedAt!.toISOString() }));
      },
    );

    app.get(
      '/workspaces/:workspaceId/favorites',
      {
        schema: {
          tags,
          summary: 'Mes favoris',
          params: workspaceParams,
          response: { 200: z.array(favoriteSchema) },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        await getMemberRole(ctx.db, req.params.workspaceId, userId);
        const rows = await ctx.db
          .select({ p: pages, position: pageFavorites.position })
          .from(pageFavorites)
          .innerJoin(pages, eq(pages.id, pageFavorites.pageId))
          .where(
            and(
              eq(pageFavorites.userId, userId),
              eq(pages.workspaceId, req.params.workspaceId),
              isNull(pages.deletedAt),
              visibleTo(userId),
            ),
          )
          .orderBy(asc(pageFavorites.position));
        return rows.map(({ p, position }) => ({ ...toSummary(p), favoritePosition: position }));
      },
    );

    // ---------------------------------------------------------------- single page

    app.get(
      '/pages/:id',
      {
        schema: {
          tags,
          summary: 'Détail d’une page',
          params: idParams,
          response: { 200: pageSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { page } = await loadPage(ctx.db, req.params.id, userId);
        return pageDto(page, userId);
      },
    );

    app.patch(
      '/pages/:id',
      {
        schema: {
          tags,
          summary: 'Modifier titre, icône, couverture, largeur',
          params: idParams,
          body: updatePageBody,
          response: { 200: pageSchema, 403: errorResponse, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { page } = await loadPage(ctx.db, req.params.id, userId, { edit: true });
        const changes = Object.keys(req.body).filter((k) => k !== 'locked');
        if (page.locked && req.body.locked !== false && changes.length > 0) {
          throw new AppError(423, 'PAGE_LOCKED', 'Cette page est verrouillée');
        }
        if (req.body.childrenOrder && (page.kind === 'database' || page.kind === 'db_row'))
          throw badRequest('Les lignes d’une base sont triées par ses vues', 'INVALID_ORDER');
        if (req.body.coverFileId) {
          const [file] = await ctx.db
            .select()
            .from(files)
            .where(
              and(eq(files.id, req.body.coverFileId), eq(files.workspaceId, page.workspaceId)),
            );
          // A cover makes the file readable by everyone who sees the page.
          if (!file || !(await canReadFile(ctx.db, file, userId)))
            throw badRequest('Fichier de couverture introuvable');
        }
        // Width (three levels) and the former full-width switch stay consistent.
        const width =
          req.body.width !== undefined
            ? { width: req.body.width, fullWidth: req.body.width === 'full' }
            : req.body.fullWidth !== undefined
              ? { width: req.body.fullWidth ? ('full' as const) : null }
              : {};
        const [updated] = await ctx.db
          .update(pages)
          .set({ ...req.body, ...width, lastEditedBy: userId })
          .where(eq(pages.id, page.id))
          .returning();
        if (req.body.locked !== undefined && req.body.locked !== page.locked) {
          // Open editors reconnect and get the new read-only state.
          await publishPageEvent(ctx.redis, { type: 'access-changed', pageIds: [page.id] });
        }
        await emit(page.workspaceId, [page.id]);
        return pageDto(updated!, userId);
      },
    );

    app.post(
      '/pages/:id/move',
      {
        schema: {
          tags,
          summary: 'Déplacer / réordonner une page',
          params: idParams,
          body: movePageBody,
          response: { 200: pageSchema, 400: errorResponse, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { page, role } = await loadPage(ctx.db, req.params.id, userId, { edit: true });
        const { parentId, afterId } = req.body;
        if (!parentId && !canEdit(role))
          throw forbidden('Les invités ne peuvent pas créer de page à la racine');

        let visibility = req.body.visibility ?? page.visibility;
        let ownerId: string | null =
          visibility === 'private' ? (page.visibility === 'private' ? page.ownerId : userId) : null;
        if (parentId) {
          if (parentId === page.id)
            throw badRequest('Une page ne peut pas être son propre parent', 'INVALID_MOVE');
          const { page: parent } = await loadPage(ctx.db, parentId, userId, { edit: true });
          if (parent.workspaceId !== page.workspaceId)
            throw badRequest('Parent dans un autre espace', 'INVALID_MOVE');
          const chain = await ancestors(ctx.db, parent.id);
          if (chain.some((a) => a.id === page.id)) {
            throw badRequest(
              'Impossible de déplacer une page dans une de ses sous-pages',
              'INVALID_MOVE',
            );
          }
          visibility = parent.visibility;
          ownerId = parent.ownerId;
        }
        // Rows stay in their database; documents cannot be moved into a database.
        if ((page.kind === 'db_row') !== (parentId !== null && (await isDatabase(parentId)))) {
          throw badRequest(
            page.kind === 'db_row'
              ? 'Une ligne ne peut pas quitter sa base de données'
              : 'Une base de données ne peut contenir que des lignes',
            'INVALID_MOVE',
          );
        }
        if (page.kind === 'db_row' && parentId !== page.parentId) {
          throw badRequest('Une ligne ne peut pas quitter sa base de données', 'INVALID_MOVE');
        }

        let reclassified: string[] = [];
        await ctx.db.transaction(async (tx) => {
          const position = await positionFor(
            tx,
            page.workspaceId,
            parentId,
            userId,
            afterId,
            page.id,
          );
          await tx
            .update(pages)
            .set({ parentId, position, lastEditedBy: userId })
            .where(eq(pages.id, page.id));
          if (visibility !== page.visibility || ownerId !== page.ownerId) {
            reclassified = await subtreeIds(tx, page.id);
            await tx
              .update(pages)
              .set({ visibility, ownerId })
              .where(inArray(pages.id, reclassified));
          }
        });
        // Made private or shared again, or moved under a page shared differently: documents open
        // in real time re-authenticate.
        if (reclassified.length === 0 && parentId !== page.parentId)
          reclassified = await subtreeIds(ctx.db, page.id);
        if (reclassified.length > 0)
          await publishPageEvent(ctx.redis, { type: 'access-changed', pageIds: reclassified });
        await emit(page.workspaceId, [page.id]);
        return pageDto(await reload(page.id), userId);
      },
    );

    app.post(
      '/pages/:id/duplicate',
      {
        schema: {
          tags,
          summary: 'Dupliquer une page et ses sous-pages',
          params: idParams,
          response: { 201: pageSchema, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { page } = await loadPage(ctx.db, req.params.id, userId, { edit: true });
        await flushPages(ctx.redis, await subtreeIds(ctx.db, page.id));
        const newId = await ctx.db.transaction((tx) => duplicateSubtree(tx, page, userId));
        reply.code(201);
        await emit(page.workspaceId, [newId]);
        return pageDto(await reload(newId), userId);
      },
    );

    app.delete(
      '/pages/:id',
      {
        schema: {
          tags,
          summary: 'Mettre une page (et ses sous-pages) à la corbeille',
          params: idParams,
          response: { 204: noContent, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { page } = await loadPage(ctx.db, req.params.id, userId, { edit: true });
        await ctx.db.transaction(async (tx) => {
          const ids = await subtreeIds(tx, page.id, sql`p.deleted_at IS NULL`);
          await tx
            .update(pages)
            .set({ deletedAt: new Date(), deletedBy: userId })
            .where(inArray(pages.id, ids));
        });
        // Answer first: the author leaves the page before the live update makes it reload (404).
        reply.code(204).send(null);
        await emit(page.workspaceId, [page.id]);
      },
    );

    app.post(
      '/pages/:id/restore',
      {
        schema: {
          tags,
          summary: 'Restaurer une page depuis la corbeille',
          description: 'Si son parent est toujours supprimé, la page est restaurée à la racine.',
          params: idParams,
          response: { 200: pageSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { page, access } = await loadPage(ctx.db, req.params.id, userId, { deleted: true });
        if (access !== 'edit') throw forbidden('Accès en lecture seule');
        await ctx.db.transaction(async (tx) => {
          const ids = await subtreeIds(
            tx,
            page.id,
            sql`p.deleted_at = ${page.deletedAt!.toISOString()}::timestamptz`,
          );
          await tx
            .update(pages)
            .set({ deletedAt: null, deletedBy: null })
            .where(inArray(pages.id, ids));
          let parentAlive = false;
          if (page.parentId) {
            const [parent] = await tx
              .select({ id: pages.id })
              .from(pages)
              .where(and(eq(pages.id, page.parentId), isNull(pages.deletedAt)));
            parentAlive = Boolean(parent);
          }
          if (page.parentId && !parentAlive) {
            const position = positionAfter(
              await lastPosition(tx, page.workspaceId, null, userId, page.id),
            );
            // A row whose database is gone becomes an ordinary page.
            await tx
              .update(pages)
              .set({
                parentId: null,
                position,
                ...(page.kind === 'db_row' ? { kind: 'page' } : {}),
              })
              .where(eq(pages.id, page.id));
          }
        });
        await emit(page.workspaceId, [page.id]);
        return pageDto(await reload(page.id), userId);
      },
    );

    app.delete(
      '/pages/:id/permanent',
      {
        schema: {
          tags,
          summary: 'Supprimer définitivement une page de la corbeille',
          params: idParams,
          response: { 204: noContent, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { page, access } = await loadPage(ctx.db, req.params.id, userId, { deleted: true });
        if (access !== 'edit') throw forbidden('Accès en lecture seule');
        const ids = await subtreeIds(ctx.db, page.id);
        const attached = await ctx.db.select().from(files).where(inArray(files.pageId, ids));
        await ctx.db.transaction(async (tx) => {
          if (attached.length)
            await tx.delete(files).where(
              inArray(
                files.id,
                attached.map((f) => f.id),
              ),
            );
          await tx.delete(pages).where(eq(pages.id, page.id));
        });
        for (const f of attached) {
          await ctx.storage
            .delete(f.storageKey)
            .catch((err: unknown) => req.log.warn({ err }, 'file cleanup failed'));
        }
        await emit(page.workspaceId, [page.id]);
        reply.code(204).send(null);
      },
    );

    app.get(
      '/pages/:id/backlinks',
      {
        schema: {
          tags,
          summary: 'Pages qui contiennent un lien vers cette page (rétroliens)',
          params: idParams,
          response: { 200: z.array(backlinkSchema), 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { page } = await loadPage(ctx.db, req.params.id, userId);
        const rows = await ctx.db
          .select({ id: pages.id, title: pages.title, icon: pages.icon })
          .from(pageLinks)
          .innerJoin(pages, eq(pages.id, pageLinks.sourcePageId))
          .where(
            and(eq(pageLinks.targetPageId, page.id), isNull(pages.deletedAt), visibleTo(userId)),
          )
          .orderBy(desc(pages.updatedAt));
        return rows;
      },
    );

    // ---------------------------------------------------------------- templates

    app.post(
      '/pages/:id/instantiate',
      {
        schema: {
          tags,
          summary: 'Créer une page à partir d’un modèle (copie du modèle et de ses sous-pages)',
          params: idParams,
          body: instantiateTemplateBody,
          response: { 201: pageSchema, 400: errorResponse, 403: errorResponse, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { page: template, role } = await loadPage(ctx.db, req.params.id, userId);
        if (!template.isTemplate)
          throw badRequest("Cette page n'est pas un modèle", 'NOT_A_TEMPLATE');
        await flushPages(ctx.redis, await subtreeIds(ctx.db, template.id));
        const parentId = req.body.parentId ?? null;
        let visibility = req.body.visibility ?? 'private';
        let ownerId: string | null = visibility === 'private' ? userId : null;
        if (parentId) {
          const { page: parent } = await loadPage(ctx.db, parentId, userId, { edit: true });
          if (parent.workspaceId !== template.workspaceId)
            throw badRequest('Parent dans un autre espace');
          visibility = parent.visibility;
          ownerId = parent.ownerId;
        } else if (!canEdit(role)) {
          throw forbidden('Accès en lecture seule');
        }
        const newId = await ctx.db.transaction(async (tx) =>
          duplicateSubtree(tx, template, userId, {
            target: {
              parentId,
              visibility,
              ownerId,
              position: positionAfter(
                await lastPosition(tx, template.workspaceId, parentId, userId),
              ),
            },
            rootTitle: template.title,
            clearTemplate: true,
          }),
        );
        reply.code(201);
        await emit(template.workspaceId, [newId]);
        return pageDto(await reload(newId), userId);
      },
    );

    // ---------------------------------------------------------------- favorites

    app.put(
      '/pages/:id/favorite',
      {
        schema: {
          tags,
          summary: 'Ajouter aux favoris',
          params: idParams,
          response: { 204: noContent, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { page } = await loadPage(ctx.db, req.params.id, userId);
        const [last] = await ctx.db
          .select({ position: pageFavorites.position })
          .from(pageFavorites)
          .where(eq(pageFavorites.userId, userId))
          .orderBy(desc(pageFavorites.position))
          .limit(1);
        await ctx.db
          .insert(pageFavorites)
          .values({ userId, pageId: page.id, position: positionAfter(last?.position ?? null) })
          .onConflictDoNothing();
        await publishUserEvent(ctx.redis, [userId], { type: 'pages-changed', pageIds: [page.id] });
        reply.code(204).send(null);
      },
    );

    app.delete(
      '/pages/:id/favorite',
      {
        schema: {
          tags,
          summary: 'Retirer des favoris',
          params: idParams,
          response: { 204: noContent },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const deleted = await ctx.db
          .delete(pageFavorites)
          .where(and(eq(pageFavorites.userId, userId), eq(pageFavorites.pageId, req.params.id)))
          .returning();
        if (deleted.length === 0) throw notFound('Favori introuvable');
        await publishUserEvent(ctx.redis, [userId], {
          type: 'pages-changed',
          pageIds: [req.params.id],
        });
        reply.code(204).send(null);
      },
    );
  };
}

/** Markdown → blocks for content typed or shared directly (no links / attachments to resolve). */
async function markdownToBlocksSimple(markdown: string) {
  return getConverter().tryParseMarkdownToBlocks(markdown);
}
