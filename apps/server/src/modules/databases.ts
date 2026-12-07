// Databases: a page (kind = database) holding a schema (properties) and views; its rows are its
// children (kind = db_row) whose values live in pages.db_values. Rows are ordinary pages: they have
// a document, sharing and trash like any page.
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { databases, pageContents, pages } from '@novio/db';
import {
  createRowBody,
  databaseSchema,
  dbRowSchema,
  errorResponse,
  idParams,
  positionAfter,
  sanitizeValues,
  shortId,
  updateDatabaseBody,
  updateRowValuesBody,
  type Database,
  type DbProperty,
  type DbRow,
  type DbValues,
  type DbView,
} from '@novio/shared';
import type { AppContext } from '../context';
import { AppError, badRequest } from '../lib/errors';
import { publishWorkspaceEvent } from '../lib/events';
import { requireAuth } from '../plugins/auth';
import type { DbOrTx } from './workspaces/service';
import { loadPage, visibleTo, type PageRow } from './pages/service';
import { workspacePageProperties } from './page-properties';

/** Schema of a new database: a status, a date and a table view. */
export function defaultDatabase(): { properties: DbProperty[]; views: DbView[] } {
  return {
    properties: [
      {
        id: 'status',
        name: 'Statut',
        type: 'select',
        options: [
          { id: 'todo', name: 'À faire', color: 'gray' },
          { id: 'doing', name: 'En cours', color: 'blue' },
          { id: 'done', name: 'Terminé', color: 'green' },
        ],
      },
      { id: 'date', name: 'Date', type: 'date' },
    ],
    views: [
      {
        id: shortId(),
        name: 'Tableau',
        type: 'table',
        filters: [],
        sorts: [],
        hiddenProperties: [],
      },
    ],
  };
}

export async function createDatabaseSchema(db: DbOrTx, pageId: string) {
  await db.insert(databases).values({ pageId, ...defaultDatabase() });
}

export async function loadSchema(db: DbOrTx, pageId: string) {
  const [row] = await db.select().from(databases).where(eq(databases.pageId, pageId));
  return row
    ? {
        properties: row.properties as DbProperty[],
        views: row.views as DbView[],
        updatedAt: row.updatedAt,
      }
    : null;
}

export function toRowDto(p: PageRow): DbRow {
  return {
    id: p.id,
    title: p.title,
    icon: p.icon,
    position: p.position,
    values: (p.dbValues ?? {}) as DbValues,
    createdBy: p.createdBy,
    lastEditedBy: p.lastEditedBy,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

export function checkSchema(properties: DbProperty[], views: DbView[]) {
  const unique = (ids: string[], what: string) => {
    if (new Set(ids).size !== ids.length) throw badRequest(`Identifiants de ${what} en double`);
  };
  unique(
    properties.map((p) => p.id),
    'propriétés',
  );
  unique(
    views.map((v) => v.id),
    'vues',
  );
  for (const p of properties) {
    unique(
      (p.options ?? []).map((o) => o.id),
      `choix (« ${p.name} »)`,
    );
  }
}

export function databaseRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['databases'];

    const emit = (workspaceId: string, pageIds: string[]) =>
      publishWorkspaceEvent(ctx.redis, workspaceId, { type: 'pages-changed', pageIds });

    const loadDatabase = async (id: string, userId: string, edit = false) => {
      const loaded = await loadPage(ctx.db, id, userId, { edit });
      if (loaded.page.kind !== 'database')
        throw badRequest("Cette page n'est pas une base de données", 'NOT_A_DATABASE');
      if (edit && loaded.page.locked)
        throw new AppError(423, 'PAGE_LOCKED', 'Cette page est verrouillée');
      const schema = await loadSchema(ctx.db, id);
      if (!schema) throw badRequest("Cette page n'est pas une base de données", 'NOT_A_DATABASE');
      return { ...loaded, schema };
    };

    const dto = (
      pageId: string,
      schema: NonNullable<Awaited<ReturnType<typeof loadSchema>>>,
    ): Database => ({
      pageId,
      properties: schema.properties,
      views: schema.views,
      updatedAt: schema.updatedAt.toISOString(),
    });

    app.get(
      '/databases/:id',
      {
        schema: {
          tags,
          summary: 'Propriétés et vues d’une base de données',
          params: idParams,
          response: { 200: databaseSchema, 400: errorResponse, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { schema } = await loadDatabase(req.params.id, userId);
        return dto(req.params.id, schema);
      },
    );

    app.patch(
      '/databases/:id',
      {
        schema: {
          tags,
          summary: 'Modifier les propriétés et / ou les vues',
          description:
            'Les tableaux envoyés remplacent les existants. Les valeurs des propriétés supprimées sont ignorées.',
          params: idParams,
          body: updateDatabaseBody,
          response: {
            200: databaseSchema,
            400: errorResponse,
            403: errorResponse,
            404: errorResponse,
          },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { page, schema } = await loadDatabase(req.params.id, userId, true);
        const properties = req.body.properties ?? schema.properties;
        const views = req.body.views ?? schema.views;
        checkSchema(properties, views);
        const [updated] = await ctx.db
          .update(databases)
          .set({ properties, views })
          .where(eq(databases.pageId, page.id))
          .returning();
        await ctx.db
          .update(pages)
          .set({ lastEditedBy: userId, updatedAt: new Date() })
          .where(eq(pages.id, page.id));
        await emit(page.workspaceId, [page.id]);
        return dto(page.id, { properties, views, updatedAt: updated!.updatedAt });
      },
    );

    app.get(
      '/databases/:id/rows',
      {
        schema: {
          tags,
          summary: 'Lignes d’une base de données (ordre manuel)',
          params: idParams,
          response: { 200: z.array(dbRowSchema), 400: errorResponse, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { page } = await loadDatabase(req.params.id, userId);
        const rows = await ctx.db
          .select()
          .from(pages)
          .where(
            and(
              eq(pages.parentId, page.id),
              eq(pages.kind, 'db_row'),
              isNull(pages.deletedAt),
              visibleTo(userId),
            ),
          )
          .orderBy(asc(pages.position))
          .limit(10_000);
        return rows.map(toRowDto);
      },
    );

    app.post(
      '/databases/:id/rows',
      {
        schema: {
          tags,
          summary: 'Ajouter une ligne',
          params: idParams,
          body: createRowBody,
          response: {
            201: dbRowSchema,
            400: errorResponse,
            403: errorResponse,
            404: errorResponse,
          },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { page, schema } = await loadDatabase(req.params.id, userId, true);
        const { values, errors } = sanitizeValues(schema.properties, req.body.values ?? {});
        if (errors.length) throw badRequest(errors.join(' ; '), 'INVALID_VALUES');
        const row = await ctx.db.transaction(async (tx) => {
          const [lastRow] = await tx
            .select({ position: pages.position })
            .from(pages)
            .where(and(eq(pages.parentId, page.id), isNull(pages.deletedAt)))
            .orderBy(desc(pages.position))
            .limit(1);
          const [created] = await tx
            .insert(pages)
            .values({
              workspaceId: page.workspaceId,
              parentId: page.id,
              kind: 'db_row',
              position: positionAfter(lastRow?.position ?? null),
              title: req.body.title ?? '',
              visibility: page.visibility,
              ownerId: page.ownerId,
              dbValues: withoutNulls(values),
              createdBy: userId,
              lastEditedBy: userId,
            })
            .returning();
          await tx.insert(pageContents).values({ pageId: created!.id });
          return created!;
        });
        await emit(page.workspaceId, [page.id, row.id]);
        reply.code(201);
        return toRowDto(row);
      },
    );

    app.patch(
      '/pages/:id/values',
      {
        schema: {
          tags,
          summary: 'Modifier les valeurs des propriétés d’une page (ou d’une ligne de base)',
          description: 'Les valeurs envoyées sont fusionnées ; `null` efface une valeur.',
          params: idParams,
          body: updateRowValuesBody,
          response: {
            200: dbRowSchema,
            400: errorResponse,
            403: errorResponse,
            404: errorResponse,
            423: errorResponse,
          },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { page } = await loadPage(ctx.db, req.params.id, userId, { edit: true });
        if (page.locked) throw new AppError(423, 'PAGE_LOCKED', 'Cette page est verrouillée');
        // A row follows its database's properties; any other page the workspace's.
        const properties =
          page.kind === 'db_row' && page.parentId
            ? (await loadSchema(ctx.db, page.parentId))?.properties
            : await workspacePageProperties(ctx.db, page.workspaceId);
        if (!properties)
          throw badRequest("Cette page n'est pas une ligne de base de données", 'NOT_A_ROW');
        const { values, errors } = sanitizeValues(properties, req.body.values);
        if (errors.length) throw badRequest(errors.join(' ; '), 'INVALID_VALUES');
        const merged = withoutNulls({ ...((page.dbValues ?? {}) as DbValues), ...values });
        const [updated] = await ctx.db
          .update(pages)
          .set({ dbValues: merged, lastEditedBy: userId })
          .where(eq(pages.id, page.id))
          .returning();
        await emit(page.workspaceId, page.parentId ? [page.parentId, page.id] : [page.id]);
        return toRowDto(updated!);
      },
    );
  };
}

function withoutNulls(values: DbValues): DbValues {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null));
}
