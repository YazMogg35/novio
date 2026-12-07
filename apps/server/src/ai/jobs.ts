import type { AppContext } from '../context';
import { AI_INDEX_ALL_JOB, AI_INDEX_PAGE_JOB } from '../lib/jobs';
import { indexPage, pagesToIndex } from './rag';
import { getAiSettings, resolveFeature } from './settings';

/** Schedules (debounced) re-indexing of a page after an edit, when semantic search is on. */
export async function scheduleIndex(ctx: AppContext, pageId: string) {
  const settings = await getAiSettings(ctx);
  if (!settings.enabled || !settings.features.embed) return;
  // Same job id while it is pending: edits within the delay are coalesced.
  await ctx.queue
    .add(
      AI_INDEX_PAGE_JOB,
      { pageId },
      { jobId: `ai-index-${pageId}`, delay: 30_000, removeOnComplete: true, removeOnFail: 50 },
    )
    .catch((err: unknown) => console.error('[novio] index scheduling failed', err));
}

export async function scheduleFullIndex(ctx: AppContext) {
  await ctx.queue.add(
    AI_INDEX_ALL_JOB,
    {},
    { jobId: `ai-index-all-${Date.now()}`, removeOnComplete: 20, removeOnFail: 20 },
  );
}

/** Indexes every page that is missing or stale (bounded per run). */
export async function indexAll(ctx: AppContext, maxPages = 5000) {
  const feature = await resolveFeature(ctx, 'embed');
  if (!feature) return { indexed: 0, failed: 0 };
  let indexed = 0;
  let failed = 0;
  const seen = new Set<string>();
  while (indexed + failed < maxPages) {
    const batch = (await pagesToIndex(ctx, feature.config.model, 100)).filter(
      (id) => !seen.has(id),
    );
    if (batch.length === 0) break;
    for (const id of batch) {
      seen.add(id);
      try {
        await indexPage(ctx, id, feature);
        indexed++;
      } catch (err) {
        failed++;
        console.error(`[novio] indexing of page ${id} failed: ${(err as Error).message}`);
        // Provider down or misconfigured: stop early instead of failing every page.
        if (failed >= 5 && indexed === 0) return { indexed, failed };
      }
    }
  }
  return { indexed, failed };
}
