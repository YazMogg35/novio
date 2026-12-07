// Daily journal: one private page per user and day, kept in the user's "Journal" folder.
import { and, between, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { pageContents, pages } from '@novio/db';
import {
  createJournalBody,
  errorResponse,
  journalDayParams,
  journalEntrySchema,
  journalListSchema,
  journalQuery,
  positionAfter,
  workspaceParams,
} from '@novio/shared';
import type { AppContext } from '../context';
import { badRequest } from '../lib/errors';
import { flushPages, publishWorkspaceEvent } from '../lib/events';
import { requireAuth } from '../plugins/auth';
import { getMemberRole, type DbOrTx } from './workspaces/service';
import { lastPosition, loadPage } from './pages/service';

const JOURNAL_ROLE = 'journal';

/** The user's folder managed by the application ("Journal", "Réunions"), created when missing. */
export async function ensureSystemFolder(
  db: DbOrTx,
  workspaceId: string,
  userId: string,
  role: string,
  title: string,
  icon: string,
): Promise<string> {
  const existing = await systemFolder(db, workspaceId, userId, role);
  if (existing) return existing;
  const [folder] = await db
    .insert(pages)
    .values({
      workspaceId,
      parentId: null,
      position: positionAfter(await lastPosition(db, workspaceId, null, userId)),
      kind: 'folder',
      title,
      icon,
      visibility: 'private',
      ownerId: userId,
      systemRole: role,
      createdBy: userId,
      lastEditedBy: userId,
    })
    .returning({ id: pages.id });
  await db.insert(pageContents).values({ pageId: folder!.id });
  return folder!.id;
}

const journalFolder = (db: DbOrTx, workspaceId: string, userId: string) =>
  systemFolder(db, workspaceId, userId, JOURNAL_ROLE);

async function systemFolder(db: DbOrTx, workspaceId: string, userId: string, role: string) {
  const [folder] = await db
    .select({ id: pages.id })
    .from(pages)
    .where(
      and(
        eq(pages.workspaceId, workspaceId),
        eq(pages.ownerId, userId),
        eq(pages.systemRole, role),
        isNull(pages.deletedAt),
      ),
    );
  return folder?.id ?? null;
}

export function journalRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['journal'];

    app.get(
      '/workspaces/:workspaceId/journal',
      {
        schema: {
          tags,
          summary: 'Mes entrées de journal sur une période',
          params: workspaceParams,
          querystring: journalQuery,
          response: { 200: journalListSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { workspaceId } = req.params;
        await getMemberRole(ctx.db, workspaceId, userId);
        const rows = await ctx.db
          .select({ date: pages.journalDate, pageId: pages.id })
          .from(pages)
          .where(
            and(
              eq(pages.workspaceId, workspaceId),
              eq(pages.ownerId, userId),
              isNull(pages.deletedAt),
              between(pages.journalDate, req.query.from, req.query.to),
            ),
          );
        return {
          entries: rows.map((r) => ({ date: r.date!, pageId: r.pageId })),
          folderId: await journalFolder(ctx.db, workspaceId, userId),
        };
      },
    );

    app.put(
      '/workspaces/:workspaceId/journal/:date',
      {
        schema: {
          tags,
          summary: 'Ouvrir (ou créer) l’entrée de journal d’un jour',
          description:
            'Idempotent : renvoie l’entrée existante, sinon la crée (201) dans le dossier « Journal » de l’utilisateur.',
          params: journalDayParams,
          body: createJournalBody,
          response: { 200: journalEntrySchema, 201: journalEntrySchema, 400: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { workspaceId, date } = req.params;
        await getMemberRole(ctx.db, workspaceId, userId);
        const parsed = new Date(`${date}T00:00:00Z`);
        if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date)
          throw badRequest('Date invalide');

        let template: { ydoc: Buffer | null; contentText: string } | null = null;
        if (req.body.templateId) {
          const { page } = await loadPage(ctx.db, req.body.templateId, userId);
          if (!page.isTemplate || page.workspaceId !== workspaceId)
            throw badRequest("Cette page n'est pas un modèle", 'NOT_A_TEMPLATE');
          await flushPages(ctx.redis, [page.id]);
          const [content] = await ctx.db
            .select({ ydoc: pageContents.ydoc, contentText: pageContents.contentText })
            .from(pageContents)
            .where(eq(pageContents.pageId, page.id));
          template = content ?? null;
        }

        const result = await ctx.db.transaction(async (tx) => {
          const existing = await tx
            .select({ id: pages.id })
            .from(pages)
            .where(
              and(
                eq(pages.workspaceId, workspaceId),
                eq(pages.ownerId, userId),
                eq(pages.journalDate, date),
                isNull(pages.deletedAt),
              ),
            );
          if (existing[0]) return { pageId: existing[0].id, created: false };

          const folderId = await ensureSystemFolder(
            tx,
            workspaceId,
            userId,
            JOURNAL_ROLE,
            'Journal',
            '📅',
          );
          const [page] = await tx
            .insert(pages)
            .values({
              workspaceId,
              parentId: folderId,
              position: positionAfter(await lastPosition(tx, workspaceId, folderId, userId)),
              title: req.body.title,
              visibility: 'private',
              ownerId: userId,
              journalDate: date,
              createdBy: userId,
              lastEditedBy: userId,
            })
            .returning({ id: pages.id });
          await tx.insert(pageContents).values({
            pageId: page!.id,
            // The template's content (the search index is rebuilt by the next save / maintenance).
            ydoc: template?.ydoc ?? null,
            contentText: template?.contentText ?? '',
            fileIds: template ? null : [],
          });
          return { pageId: page!.id, created: true };
        });
        if (result.created) {
          await publishWorkspaceEvent(ctx.redis, workspaceId, {
            type: 'pages-changed',
            pageIds: [result.pageId],
          });
          reply.code(201);
        }
        return { date, pageId: result.pageId };
      },
    );
  };
}
