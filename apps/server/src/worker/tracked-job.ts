import { eq } from 'drizzle-orm';
import { jobs } from '@novio/db';
import type { AppContext } from '../context';
import { publishUserEvent } from '../lib/events';

type JobRow = typeof jobs.$inferSelect;

/**
 * Runs a user-visible job (row in `jobs`): status, throttled progress updates and live events
 * ("jobs-changed") so that the interface can show a progress bar.
 */
export async function runTrackedJob(
  ctx: AppContext,
  jobId: string,
  run: (
    row: JobRow,
    progress: (done: number, total: number) => Promise<void>,
  ) => Promise<Record<string, unknown>>,
) {
  const [row] = await ctx.db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!row) return { skipped: true };
  const notify = () => publishUserEvent(ctx.redis, [row.userId], { type: 'jobs-changed' });
  await ctx.db.update(jobs).set({ status: 'running' }).where(eq(jobs.id, jobId));
  await notify();
  let lastUpdate = 0;
  const progress = async (done: number, total: number) => {
    const now = Date.now();
    if (now - lastUpdate < 500 && done < total) return;
    lastUpdate = now;
    await ctx.db.update(jobs).set({ progress: done, total }).where(eq(jobs.id, jobId));
    await notify();
  };
  try {
    const result = await run(row, progress);
    await ctx.db
      .update(jobs)
      .set({ status: 'done', result, finishedAt: new Date() })
      .where(eq(jobs.id, jobId));
    return { ok: true };
  } catch (err) {
    console.error(`[novio] job ${row.type} ${jobId} failed`, err);
    await ctx.db
      .update(jobs)
      .set({
        status: 'failed',
        error: (err as Error).message?.slice(0, 500) || 'Erreur inconnue',
        finishedAt: new Date(),
      })
      .where(eq(jobs.id, jobId));
  } finally {
    await notify();
  }
  return { ok: false };
}
