import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import * as Y from 'yjs';
import { pageContents, pages, publicLinks, users } from '@novio/db';
import {
  errorResponse,
  idParams,
  PAGE_FRAGMENT,
  publicFileParams,
  publicLinkBody,
  publicLinkSchema,
  publicPageQuery,
  publicPageSchema,
  publicParams,
  type DbProperty,
  type PageWidth,
  type PublicPage,
  type UserPreferences,
} from '@novio/shared';
import type { AppContext } from '../context';
import { randomToken } from '../lib/crypto';
import { forbidden, notFound } from '../lib/errors';
import { flushPages } from '../lib/events';
import { noContent } from '../lib/schemas';
import { requireAuth } from '../plugins/auth';
import { copyWhiteboard } from '../collab/whiteboard';
import { signFileUrl } from './files';
import { ancestors, canEdit, loadPage, subtreeIds } from './pages/service';
import { loadSchema, toRowDto } from './databases';

/** Management of a page's public link (`/api/pages/:id/public-link`), members with edit access. */
export function publicLinkRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['sharing'];
    const url = (token: string) => `${ctx.config.PUBLIC_URL}/s/${token}`;

    const load = async (pageId: string, userId: string) => {
      const loaded = await loadPage(ctx.db, pageId, userId, { edit: true });
      if (!canEdit(loaded.role)) throw forbidden('Les invités ne peuvent pas publier de page');
      return loaded.page;
    };

    app.get(
      '/:id/public-link',
      {
        schema: {
          tags,
          summary: 'Lien public de la page',
          params: idParams,
          response: { 200: publicLinkSchema },
        },
      },
      async (req) => {
        const { page } = await loadPage(ctx.db, req.params.id, requireAuth(req).userId);
        const [link] = await ctx.db
          .select()
          .from(publicLinks)
          .where(eq(publicLinks.pageId, page.id));
        return link
          ? { enabled: true, url: url(link.token), includeSubpages: link.includeSubpages }
          : { enabled: false, url: null, includeSubpages: true };
      },
    );

    app.put(
      '/:id/public-link',
      {
        schema: {
          tags,
          summary: 'Publier la page en lecture seule sur le web (ou modifier les options)',
          params: idParams,
          body: publicLinkBody,
          response: { 200: publicLinkSchema, 403: errorResponse },
        },
      },
      async (req) => {
        const userId = requireAuth(req).userId;
        const page = await load(req.params.id, userId);
        const [link] = await ctx.db
          .insert(publicLinks)
          .values({
            pageId: page.id,
            token: randomToken(18),
            includeSubpages: req.body.includeSubpages,
            createdBy: userId,
          })
          .onConflictDoUpdate({
            target: publicLinks.pageId,
            set: { includeSubpages: req.body.includeSubpages },
          })
          .returning();
        return { enabled: true, url: url(link!.token), includeSubpages: link!.includeSubpages };
      },
    );

    app.delete(
      '/:id/public-link',
      {
        schema: {
          tags,
          summary: 'Dépublier (le lien cesse de fonctionner)',
          params: idParams,
          response: { 204: noContent },
        },
      },
      async (req, reply) => {
        const page = await load(req.params.id, requireAuth(req).userId);
        await ctx.db.delete(publicLinks).where(eq(publicLinks.pageId, page.id));
        reply.code(204).send(null);
      },
    );
  };
}

/** Read-only access without an account (`/api/public/:token`). */
export function publicRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    const tags = ['public'];
    const limit = { rateLimit: { max: 120, timeWindow: '1 minute' } };

    app.addHook('onSend', async (_req, reply) => {
      reply.header('x-robots-tag', 'noindex, nofollow');
      reply.header('cache-control', 'no-store');
      reply.header('referrer-policy', 'no-referrer');
    });

    /** Resolves the link and the set of page ids it exposes (root, plus sub-pages if enabled). */
    const resolve = async (token: string) => {
      const [row] = await ctx.db
        .select({ link: publicLinks, root: pages })
        .from(publicLinks)
        .innerJoin(pages, eq(pages.id, publicLinks.pageId))
        .where(and(eq(publicLinks.token, token), isNull(pages.deletedAt)));
      if (!row) throw notFound('Ce lien n’existe pas ou n’est plus partagé');
      const ids = row.link.includeSubpages
        ? await subtreeIds(ctx.db, row.root.id, sql`p.deleted_at IS NULL`)
        : [row.root.id];
      return { root: row.root, link: row.link, ids: new Set(ids) };
    };

    /**
     * Width shown to visitors: the page's own width, otherwise the default width of the person who
     * published it (anonymous visitors have no setting of their own), as they see it themselves.
     */
    const publishedWidth = async (
      page: { width: PageWidth | null; fullWidth: boolean },
      publisherId: string | null,
    ): Promise<PageWidth | null> => {
      if (page.width) return page.width;
      if (page.fullWidth) return 'full';
      if (!publisherId) return null;
      const [publisher] = await ctx.db
        .select({ preferences: users.preferences })
        .from(users)
        .where(eq(users.id, publisherId));
      const editor = (publisher?.preferences as UserPreferences | null)?.editor;
      return editor?.width ?? (editor?.fullWidth ? 'full' : null);
    };

    app.get(
      '/:token',
      {
        config: limit,
        schema: {
          tags,
          summary: 'Page publiée (lecture seule)',
          security: [],
          params: publicParams,
          querystring: publicPageQuery,
          response: { 200: publicPageSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const { root, link, ids } = await resolve(req.params.token);
        const targetId = req.query.pageId ?? root.id;
        if (!ids.has(targetId)) throw notFound('Page introuvable');
        await flushPages(ctx.redis, [targetId]);
        const [target] = await ctx.db.select().from(pages).where(eq(pages.id, targetId));
        const [content] = await ctx.db
          .select()
          .from(pageContents)
          .where(eq(pageContents.pageId, targetId));

        // Copy only the document (fragment, or whiteboard): no comment threads, no editing history.
        let ydoc: string | null = null;
        if (content?.ydoc) {
          const source = new Y.Doc();
          Y.applyUpdate(source, new Uint8Array(content.ydoc));
          const clean = new Y.Doc();
          clean.getXmlFragment(PAGE_FRAGMENT).insert(
            0,
            source
              .getXmlFragment(PAGE_FRAGMENT)
              .toArray()
              .map((n) => (n as Y.XmlElement).clone()),
          );
          copyWhiteboard(source, clean);
          ydoc = Buffer.from(Y.encodeStateAsUpdate(clean)).toString('base64');
          source.destroy();
          clean.destroy();
        }

        const chain = await ancestors(ctx.db, targetId);
        const rootIndex = chain.findIndex((a) => a.id === root.id);
        const breadcrumb =
          targetId === root.id ? [] : chain.slice(rootIndex === -1 ? chain.length : rootIndex);
        const children =
          ids.size > 1
            ? await ctx.db
                .select({ id: pages.id, title: pages.title, icon: pages.icon, kind: pages.kind })
                .from(pages)
                .where(and(eq(pages.parentId, targetId), isNull(pages.deletedAt)))
                .orderBy(asc(pages.position))
            : [];
        // Databases: shared rows with their values, without people (not public information).
        let database: PublicPage['database'] = null;
        let row: PublicPage['row'] = null;
        const publicProps = (props: DbProperty[]) => props.filter((p) => p.type !== 'person');
        if (target!.kind === 'database') {
          const schema = await loadSchema(ctx.db, target!.id);
          if (schema) {
            const rows = await ctx.db
              .select()
              .from(pages)
              .where(
                and(
                  eq(pages.parentId, target!.id),
                  eq(pages.kind, 'db_row'),
                  isNull(pages.deletedAt),
                ),
              )
              .orderBy(asc(pages.position));
            const properties = publicProps(schema.properties);
            const keep = new Set(properties.map((p) => p.id));
            database = {
              properties,
              view: schema.views[0] ?? null,
              rows: rows
                .filter((r) => ids.has(r.id))
                .map(toRowDto)
                .map((r) => ({
                  ...r,
                  values: Object.fromEntries(Object.entries(r.values).filter(([k]) => keep.has(k))),
                })),
            };
          }
        } else if (target!.kind === 'db_row' && target!.parentId) {
          const schema = await loadSchema(ctx.db, target!.parentId);
          if (schema) {
            const properties = publicProps(schema.properties);
            const keep = new Set(properties.map((p) => p.id));
            row = {
              properties,
              values: Object.fromEntries(
                Object.entries(toRowDto(target!).values).filter(([k]) => keep.has(k)),
              ),
            };
          }
        }
        return {
          database,
          row,
          rootId: root.id,
          page: {
            id: target!.id,
            title: target!.title,
            icon: target!.icon,
            kind: target!.kind,
            coverUrl: target!.coverFileId ? signFileUrl(ctx, target!.coverFileId).url : null,
            coverOffset: target!.coverOffset,
            fullWidth: target!.fullWidth,
            width: await publishedWidth(target!, link.createdBy),
            updatedAt: target!.updatedAt.toISOString(),
          },
          ydoc,
          breadcrumb,
          // The rows of a database are shown in its table, not as sub-pages.
          children: database ? [] : children.filter((c) => ids.has(c.id)),
          sharedPageIds: [...ids],
        };
      },
    );

    app.get(
      '/:token/files/:fileId',
      {
        config: limit,
        schema: {
          tags,
          summary: 'URL signée d’un fichier d’une page publiée',
          security: [],
          params: publicFileParams,
        },
      },
      async (req) => {
        const { ids } = await resolve(req.params.token);
        const list = [...ids];
        // Shown by a published page, and stored in the same workspace: a page citing the id of a
        // file of another workspace never gives access to it.
        const used = await ctx.db.execute<{ ok: boolean }>(sql`
          SELECT EXISTS (
            SELECT 1 FROM pages p
              JOIN files f ON f.id = ${req.params.fileId}
                          AND f.workspace_id = p.workspace_id AND f.deleted_at IS NULL
              LEFT JOIN page_contents c ON c.page_id = p.id
             WHERE p.id IN (${sql.join(
               list.map((id) => sql`${id}`),
               sql`, `,
             )})
               AND (p.cover_file_id = f.id OR f.id = ANY(c.file_ids))
          ) AS ok`);
        if (!used.rows[0]?.ok) throw notFound('Fichier introuvable');
        return { url: signFileUrl(ctx, req.params.fileId).url };
      },
    );
  };
}
