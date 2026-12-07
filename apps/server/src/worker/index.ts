import { createServer, type Server } from 'node:http';
import { Worker, type Job } from 'bullmq';
import { QUEUE_NAME, type AppContext } from '../context';
import { publishWorkspaceEvent } from '../lib/events';
import { indexAll, scheduleFullIndex } from '../ai/jobs';
import { indexPage } from '../ai/rag';
import {
  AI_INDEX_ALL_JOB,
  AI_INDEX_PAGE_JOB,
  EXPORT_JOB,
  MEETING_JOB,
  IMPORT_JOB,
  MAINTENANCE_JOB,
  REINDEX_JOB,
  STORAGE_DELETE_JOB,
} from '../lib/jobs';
import { runExport, type ExportParams } from '../markdown/export-job';
import { runImport, type ImportParams } from '../markdown/import-job';
import { runMeeting, type MeetingParams } from '../ai/meeting';
import { runTrackedJob } from './tracked-job';
import { MAIL_JOB, type MailMessage } from '../lib/mail';
import { reindexPages, runMaintenance } from '../modules/maintenance';

/** Job processors are registered here as features land (import, export, AI indexing…). */
const processors: Record<string, (job: Job, ctx: AppContext) => Promise<unknown>> = {
  noop: async () => ({ ok: true }),
  [MAIL_JOB]: async (job, ctx) => {
    if (!ctx.smtp) throw new Error('SMTP non configuré');
    await ctx.smtp.send(job.data as MailMessage);
    return { sent: true };
  },
  [STORAGE_DELETE_JOB]: async (job, ctx) => {
    const { keys } = job.data as { keys: string[] };
    for (const key of keys) await ctx.storage.delete(key);
    return { deleted: keys.length };
  },
  [REINDEX_JOB]: async (_job, ctx) => ({ reindexed: await reindexPages(ctx) }),
  [AI_INDEX_PAGE_JOB]: async (job, ctx) => ({
    chunks: await indexPage(ctx, (job.data as { pageId: string }).pageId),
  }),
  [AI_INDEX_ALL_JOB]: async (_job, ctx) => indexAll(ctx),
  [IMPORT_JOB]: (job, ctx) =>
    runTrackedJob(ctx, (job.data as { jobId: string }).jobId, async (row, progress) => {
      const report = await runImport(
        ctx,
        { ...row, params: row.params as unknown as ImportParams },
        progress,
      );
      // Uploaded sources are no longer needed.
      for (const s of (row.params as unknown as ImportParams).sources)
        await ctx.storage.delete(s.key).catch(() => {});
      await publishWorkspaceEvent(ctx.redis, row.workspaceId, {
        type: 'pages-changed',
        pageIds: report.rootPages.map((p) => p.id),
      });
      // New pages: refresh the semantic index (no-op when AI search is off).
      if (report.pagesCreated > 0) await scheduleFullIndex(ctx).catch(() => {});
      return report as unknown as Record<string, unknown>;
    }),
  [EXPORT_JOB]: (job, ctx) =>
    runTrackedJob(
      ctx,
      (job.data as { jobId: string }).jobId,
      async (row, progress) =>
        (await runExport(
          ctx,
          { ...row, params: row.params as ExportParams },
          progress,
        )) as unknown as Record<string, unknown>,
    ),
  [MEETING_JOB]: (job, ctx) =>
    runTrackedJob(
      ctx,
      (job.data as { jobId: string }).jobId,
      async (row, progress) =>
        (await runMeeting(
          ctx,
          { ...row, params: row.params as unknown as MeetingParams },
          progress,
        )) as unknown as Record<string, unknown>,
    ),
  [MAINTENANCE_JOB]: async (_job, ctx) => {
    const result = await runMaintenance(ctx);
    await scheduleFullIndex(ctx).catch(() => {}); // catch up stale embeddings
    console.log('[novio] maintenance', JSON.stringify(result));
    return result;
  },
};

/** Runs one job synchronously (used by tests; the worker does the same for queued jobs). */
export async function processJob(name: string, data: unknown, ctx: AppContext) {
  const processor = processors[name];
  if (!processor) throw new Error(`Unknown job ${name}`);
  return processor({ name, data } as Job, ctx);
}

export async function startWorker(ctx: AppContext): Promise<{ worker: Worker; health: Server }> {
  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      const processor = processors[job.name];
      if (!processor) throw new Error(`Unknown job ${job.name}`);
      return processor(job, ctx);
    },
    { connection: ctx.redis.duplicate({ maxRetriesPerRequest: null }), concurrency: 2 },
  );
  worker.on('failed', (job, err) => {
    console.error(`[novio] job ${job?.name} (${job?.id}) failed: ${err.message}`);
  });

  // Daily maintenance, plus a re-indexing pass at start-up (cheap when nothing is pending).
  await ctx.queue.upsertJobScheduler(
    'daily-maintenance',
    { pattern: ctx.config.MAINTENANCE_CRON, tz: process.env.TZ || 'Europe/Paris' },
    { name: MAINTENANCE_JOB, opts: { removeOnComplete: 30, removeOnFail: 30 } },
  );
  await ctx.queue.add(REINDEX_JOB, {}, { removeOnComplete: 10, removeOnFail: 10 });

  const health = createServer((_req, res) => {
    const ok = worker.isRunning();
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: ok ? 'ok' : 'error' }));
  });
  health.listen(ctx.config.WORKER_HEALTH_PORT, ctx.config.HOST);
  return { worker, health };
}
