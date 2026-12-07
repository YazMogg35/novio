// Workspace page properties (shared by all pages: tags, dates, statuses…) and collections (saved
// views of the workspace's pages). Values are stored in pages.db_values like database rows.
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { collections, workspaces } from '@novio/db';
import {
  collectionSchema,
  createCollectionBody,
  errorResponse,
  idParams,
  pagePropertiesSchema,
  TAGS_PROPERTY,
  updateCollectionBody,
  updatePagePropertiesBody,
  workspaceParams,
  type Collection,
  type DbProperty,
  type DbView,
} from '@novio/shared';
import type { AppContext } from '../context';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { publishWorkspaceEvent } from '../lib/events';
import { noContent } from '../lib/schemas';
import { requireAuth } from '../plugins/auth';
import { checkSchema } from './databases';
import { canEdit } from './pages/service';
import { getMemberRole, type DbOrTx } from './workspaces/service';

const tagsProperty = (): DbProperty => ({
  id: TAGS_PROPERTY,
  name: 'Tags',
  type: 'multi_select',
  options: [],
});

/** Page properties of a workspace; the Tags property always exists (first). */
export async function workspacePageProperties(
  db: DbOrTx,
  workspaceId: string,
): Promise<DbProperty[]> {
  const [ws] = await db
    .select({ props: workspaces.pageProperties })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  const props = (ws?.props ?? []) as DbProperty[];
  return props.some((p) => p.id === TAGS_PROPERTY) ? props : [tagsProperty(), ...props];
}

const toCollectionDto = (c: typeof collections.$inferSelect): Collection => ({
  id: c.id,
  workspaceId: c.workspaceId,
  name: c.name,
  view: c.view as DbView,
  createdBy: c.createdBy,
  updatedAt: c.updatedAt.toISOString(),
});

export function pagePropertiesRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['pages'];
    const changed = (workspaceId: string) =>
      publishWorkspaceEvent(ctx.redis, workspaceId, { type: 'workspace-changed' });

    /** Members only (guests only see pages shared with them). */
    const member = async (workspaceId: string, userId: string) => {
      const role = await getMemberRole(ctx.db, workspaceId, userId);
      if (!canEdit(role)) throw forbidden('Réservé aux membres de l’espace');
      return role;
    };

    app.get(
      '/workspaces/:workspaceId/page-properties',
      {
        schema: {
          tags,
          summary: 'Propriétés des pages de l’espace (dont les tags)',
          params: workspaceParams,
          response: { 200: pagePropertiesSchema },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        await getMemberRole(ctx.db, req.params.workspaceId, userId);
        return { properties: await workspacePageProperties(ctx.db, req.params.workspaceId) };
      },
    );

    app.put(
      '/workspaces/:workspaceId/page-properties',
      {
        schema: {
          tags,
          summary: 'Remplacer les propriétés des pages de l’espace',
          description: 'La propriété « Tags » (`tags`, sélection multiple) est obligatoire.',
          params: workspaceParams,
          body: updatePagePropertiesBody,
          response: { 200: pagePropertiesSchema, 400: errorResponse, 403: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { workspaceId } = req.params;
        await member(workspaceId, userId);
        const { properties } = req.body;
        checkSchema(properties, []);
        const tagsProp = properties.find((p) => p.id === TAGS_PROPERTY);
        if (!tagsProp || tagsProp.type !== 'multi_select')
          throw badRequest('La propriété « Tags » ne peut pas être supprimée ni changer de type');
        await ctx.db
          .update(workspaces)
          .set({ pageProperties: properties })
          .where(eq(workspaces.id, workspaceId));
        await changed(workspaceId);
        return { properties };
      },
    );

    app.get(
      '/workspaces/:workspaceId/collections',
      {
        schema: {
          tags,
          summary: 'Collections de l’espace',
          params: workspaceParams,
          response: { 200: z.array(collectionSchema), 403: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        await member(req.params.workspaceId, userId);
        const rows = await ctx.db
          .select()
          .from(collections)
          .where(eq(collections.workspaceId, req.params.workspaceId))
          .orderBy(asc(collections.name));
        return rows.map(toCollectionDto);
      },
    );

    app.post(
      '/workspaces/:workspaceId/collections',
      {
        schema: {
          tags,
          summary: 'Créer une collection',
          params: workspaceParams,
          body: createCollectionBody,
          response: { 201: collectionSchema, 403: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        await member(req.params.workspaceId, userId);
        const [row] = await ctx.db
          .insert(collections)
          .values({ workspaceId: req.params.workspaceId, ...req.body, createdBy: userId })
          .returning();
        await changed(req.params.workspaceId);
        reply.code(201);
        return toCollectionDto(row!);
      },
    );

    const loadCollection = async (id: string, userId: string) => {
      const [row] = await ctx.db.select().from(collections).where(eq(collections.id, id));
      if (!row) throw notFound('Collection introuvable');
      await member(row.workspaceId, userId).catch(() => {
        throw notFound('Collection introuvable');
      });
      return row;
    };

    app.patch(
      '/collections/:id',
      {
        schema: {
          tags,
          summary: 'Renommer une collection ou modifier sa vue',
          params: idParams,
          body: updateCollectionBody,
          response: { 200: collectionSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const row = await loadCollection(req.params.id, userId);
        const [updated] = await ctx.db
          .update(collections)
          .set(req.body)
          .where(and(eq(collections.id, row.id)))
          .returning();
        await changed(row.workspaceId);
        return toCollectionDto(updated!);
      },
    );

    app.delete(
      '/collections/:id',
      {
        schema: {
          tags,
          summary: 'Supprimer une collection (les pages ne sont pas touchées)',
          params: idParams,
          response: { 204: noContent, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const row = await loadCollection(req.params.id, userId);
        await ctx.db.delete(collections).where(eq(collections.id, row.id));
        await changed(row.workspaceId);
        reply.code(204).send(null);
      },
    );
  };
}
