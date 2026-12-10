import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { jobs } from '@novio/db';
import {
  errorResponse,
  exportPageBody,
  idParams,
  jobSchema,
  workspaceParams,
  type Job,
  jobType,
} from '@novio/shared';
import { v7 as uuidv7 } from 'uuid';
import type { AppContext } from '../context';
import { AppError, badRequest, forbidden, notFound } from '../lib/errors';
import { EXPORT_JOB, IMPORT_JOB } from '../lib/jobs';
import { requireAuth } from '../plugins/auth';
import { canEdit, loadPage } from './pages/service';
import { getMemberRole } from './workspaces/service';

type JobRow = typeof jobs.$inferSelect;

export function toJobDto(j: JobRow): Job {
  const result = j.result ? { ...j.result } : null;
  if (result && j.type === 'export') delete result.key; // storage key stays internal
  return {
    id: j.id,
    workspaceId: j.workspaceId,
    type: jobType.safeParse(j.type).data ?? 'import',
    status: j.status as Job['status'],
    progress: j.progress,
    total: j.total,
    result: result as Job['result'],
    error: j.error,
    createdAt: j.createdAt.toISOString(),
    finishedAt: j.finishedAt?.toISOString() ?? null,
  };
}

const jobOptions = { attempts: 1, removeOnComplete: 100, removeOnFail: 100 };

export function jobRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['import-export'];

    app.post(
      '/workspaces/:workspaceId/imports',
      {
        schema: {
          tags,
          summary:
            'Importer des fichiers Markdown (.md, .markdown) ou une archive .zip (Notion, Obsidian…)',
          description:
            'multipart/form-data : `files` (un ou plusieurs), `parentId` (page de destination, facultatif), `visibility` (`private` | `workspace`, à la racine). Traitement en tâche de fond : suivre la tâche renvoyée.',
          consumes: ['multipart/form-data'],
          params: workspaceParams,
          response: { 202: jobSchema, 400: errorResponse, 413: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { workspaceId } = req.params;
        const role = await getMemberRole(ctx.db, workspaceId, userId);
        if (!req.isMultipart()) throw badRequest('multipart/form-data attendu');

        const jobId = uuidv7();
        const sources: { key: string; name: string }[] = [];
        let parentId: string | null = null;
        let visibility: 'private' | 'workspace' = 'private';
        const maxBytes = ctx.config.MAX_IMPORT_MB * 1024 * 1024;
        try {
          for await (const part of req.parts({ limits: { fileSize: maxBytes, files: 50 } })) {
            if (part.type === 'field') {
              if (part.fieldname === 'parentId' && typeof part.value === 'string' && part.value) {
                const parsed = z.uuid().safeParse(part.value);
                if (!parsed.success) throw badRequest('parentId invalide');
                const { page } = await loadPage(ctx.db, parsed.data, userId, { edit: true });
                if (page.workspaceId !== workspaceId)
                  throw badRequest('Page de destination dans un autre espace');
                parentId = page.id;
              }
              if (part.fieldname === 'visibility' && part.value === 'workspace')
                visibility = 'workspace';
              continue;
            }
            const name = part.filename.replace(/[/\\]/g, '_').slice(0, 200) || 'import.md';
            const key = `imports/${jobId}/${sources.length}-${name}`;
            await ctx.storage.put(key, part.file, 'application/octet-stream');
            if (part.file.truncated) {
              throw new AppError(
                413,
                'FILE_TOO_LARGE',
                `Import trop volumineux (max ${ctx.config.MAX_IMPORT_MB} Mo par fichier)`,
              );
            }
            sources.push({ key, name });
          }
          if (!parentId && !canEdit(role))
            throw forbidden('Les invités ne peuvent importer que dans une page partagée');
          if (sources.length === 0) throw badRequest('Aucun fichier reçu');
        } catch (err) {
          for (const s of sources) await ctx.storage.delete(s.key).catch(() => {});
          throw err;
        }

        const [job] = await ctx.db
          .insert(jobs)
          .values({
            id: jobId,
            workspaceId,
            userId,
            type: 'import',
            params: { sources, parentId, visibility },
          })
          .returning();
        await ctx.queue.add(IMPORT_JOB, { jobId }, jobOptions);
        reply.code(202);
        return toJobDto(job!);
      },
    );

    const startExport = async (
      workspaceId: string,
      userId: string,
      params: Record<string, unknown>,
    ) => {
      const [job] = await ctx.db
        .insert(jobs)
        .values({ workspaceId, userId, type: 'export', params })
        .returning();
      await ctx.queue.add(EXPORT_JOB, { jobId: job!.id }, jobOptions);
      return toJobDto(job!);
    };

    app.post(
      '/pages/:id/export',
      {
        schema: {
          tags,
          summary: 'Exporter une page (et ses sous-pages) en Markdown (.zip)',
          params: idParams,
          body: exportPageBody,
          response: { 202: jobSchema, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { page } = await loadPage(ctx.db, req.params.id, userId);
        reply.code(202);
        return startExport(page.workspaceId, userId, {
          pageId: page.id,
          includeSubpages: req.body.includeSubpages,
        });
      },
    );

    app.post(
      '/workspaces/:workspaceId/export',
      {
        schema: {
          tags,
          summary: 'Exporter tout l’espace (pages visibles) en Markdown (.zip)',
          params: workspaceParams,
          response: { 202: jobSchema },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        await getMemberRole(ctx.db, req.params.workspaceId, userId);
        reply.code(202);
        return startExport(req.params.workspaceId, userId, {});
      },
    );

    const loadJob = async (id: string, userId: string) => {
      const [job] = await ctx.db
        .select()
        .from(jobs)
        .where(and(eq(jobs.id, id), eq(jobs.userId, userId)));
      if (!job) throw notFound('Tâche introuvable');
      return job;
    };

    app.get(
      '/jobs/:id',
      {
        schema: {
          tags,
          summary: 'État d’une tâche d’import / export',
          params: idParams,
          response: { 200: jobSchema, 404: errorResponse },
        },
      },
      async (req) => toJobDto(await loadJob(req.params.id, requireAuth(req).userId)),
    );

    app.get(
      '/workspaces/:workspaceId/jobs',
      {
        schema: {
          tags,
          summary: 'Mes dernières tâches d’import / export',
          params: workspaceParams,
          response: { 200: z.array(jobSchema) },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        await getMemberRole(ctx.db, req.params.workspaceId, userId);
        const rows = await ctx.db
          .select()
          .from(jobs)
          .where(and(eq(jobs.workspaceId, req.params.workspaceId), eq(jobs.userId, userId)))
          .orderBy(desc(jobs.createdAt))
          .limit(20);
        return rows.map(toJobDto);
      },
    );

    app.get(
      '/jobs/:id/download',
      { schema: { tags, summary: 'Télécharger l’archive d’un export terminé', params: idParams } },
      async (req, reply) => {
        const job = await loadJob(req.params.id, requireAuth(req).userId);
        const result = job.result as { key?: string; filename?: string; size?: number } | null;
        if (job.type !== 'export' || job.status !== 'done' || !result?.key)
          throw notFound('Export non disponible');
        const stream: Readable = await ctx.storage.get(result.key);
        return reply
          .header('content-type', 'application/zip')
          .header(
            'content-disposition',
            `attachment; filename*=UTF-8''${encodeURIComponent(result.filename ?? 'export.zip')}`,
          )
          .header('cache-control', 'private, no-store')
          .send(stream);
      },
    );
  };
}
