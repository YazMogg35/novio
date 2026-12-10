import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import * as Y from 'yjs';
import {
  files,
  jobs,
  oauthClients,
  pageContents,
  pageVersions,
  pages,
  sessions,
  workspaceInvites,
} from '@novio/db';
import { extractDocument } from '../collab/extract';
import type { AppContext } from '../context';
import { saveProjections } from './pages/projections';
import { subtreeIds } from './pages/service';

const BATCH = 200;

/** Computes missing projections (documents stored before file references were tracked). */
export async function reindexPages(ctx: AppContext): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await ctx.db
      .select({
        pageId: pageContents.pageId,
        ydoc: pageContents.ydoc,
        workspaceId: pages.workspaceId,
      })
      .from(pageContents)
      .innerJoin(pages, eq(pages.id, pageContents.pageId))
      .where(and(isNull(pageContents.fileIds), isNotNull(pageContents.ydoc)))
      .limit(BATCH);
    if (rows.length === 0) return total;
    for (const row of rows) {
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, new Uint8Array(row.ydoc!));
        await saveProjections(
          ctx.db,
          { id: row.pageId, workspaceId: row.workspaceId },
          extractDocument(doc),
        );
      } catch (err) {
        console.error(`[novio] reindex failed for page ${row.pageId}`, err);
        // Mark as indexed (empty) so that one corrupt document does not block file clean-up forever.
        await ctx.db
          .update(pageContents)
          .set({ fileIds: [] })
          .where(eq(pageContents.pageId, row.pageId));
      } finally {
        doc.destroy();
      }
      total++;
    }
  }
}

async function deleteFiles(ctx: AppContext, rows: { id: string; storageKey: string }[]) {
  for (const f of rows) {
    await ctx.storage
      .delete(f.storageKey)
      .catch((err: unknown) => console.error('[novio] storage delete failed', err));
  }
  if (rows.length)
    await ctx.db.delete(files).where(
      inArray(
        files.id,
        rows.map((f) => f.id),
      ),
    );
}

/** Permanently deletes pages that have been in the trash longer than TRASH_RETENTION_DAYS. */
export async function purgeTrash(
  ctx: AppContext,
  now = new Date(),
): Promise<{ pages: number; files: number }> {
  const days = ctx.config.TRASH_RETENTION_DAYS;
  if (days === 0) return { pages: 0, files: 0 };
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  // Roots of each deletion (their sub-pages were trashed with them).
  const roots = await ctx.db.execute<{ id: string }>(sql`
    SELECT p.id FROM pages p
    LEFT JOIN pages parent ON parent.id = p.parent_id
    WHERE p.deleted_at IS NOT NULL AND p.deleted_at < ${cutoff.toISOString()}::timestamptz
      AND (parent.id IS NULL OR parent.deleted_at IS NULL OR parent.deleted_at <> p.deleted_at)`);
  let pageCount = 0;
  let fileCount = 0;
  for (const { id } of roots.rows) {
    const ids = await subtreeIds(ctx.db, id);
    const attached = await ctx.db
      .select({ id: files.id, storageKey: files.storageKey })
      .from(files)
      .where(inArray(files.pageId, ids));
    await deleteFiles(ctx, attached);
    await ctx.db.delete(pages).where(eq(pages.id, id));
    pageCount += ids.length;
    fileCount += attached.length;
  }
  return { pages: pageCount, files: fileCount };
}

/**
 * Deletes uploaded files that no document, cover or avatar references any more (e.g. an image
 * removed from a page), once ORPHAN_FILE_GRACE_HOURS have passed since the upload.
 * Skipped while some documents are not indexed yet, to never delete a file still in use.
 */
export async function purgeOrphanFiles(ctx: AppContext, now = new Date()): Promise<number | null> {
  const pending = await ctx.db.$count(
    pageContents,
    and(isNull(pageContents.fileIds), isNotNull(pageContents.ydoc)),
  );
  if (pending > 0) return null;
  const cutoff = new Date(now.getTime() - ctx.config.ORPHAN_FILE_GRACE_HOURS * 3_600_000);
  let total = 0;
  for (;;) {
    const orphans = await ctx.db
      .select({ id: files.id, storageKey: files.storageKey })
      .from(files)
      .where(
        and(
          lt(files.createdAt, cutoff),
          sql`NOT EXISTS (SELECT 1 FROM page_contents c WHERE ${files.id} = ANY(c.file_ids))`,
          sql`NOT EXISTS (SELECT 1 FROM page_versions v WHERE ${files.id} = ANY(v.file_ids))`,
          sql`NOT EXISTS (SELECT 1 FROM pages p WHERE p.cover_file_id = ${files.id})`,
          sql`NOT EXISTS (SELECT 1 FROM users u WHERE u.avatar_file_id = ${files.id})`,
        ),
      )
      .limit(BATCH);
    if (orphans.length === 0) return total;
    await deleteFiles(ctx, orphans);
    total += orphans.length;
  }
}

/** Deletes snapshots older than VERSION_RETENTION_DAYS (0 = keep forever). */
export async function purgeVersions(ctx: AppContext, now = new Date()): Promise<number> {
  const days = ctx.config.VERSION_RETENTION_DAYS;
  if (days === 0) return 0;
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const deleted = await ctx.db
    .delete(pageVersions)
    .where(lt(pageVersions.createdAt, cutoff))
    .returning({ id: pageVersions.id });
  return deleted.length;
}

/** Deletes import / export jobs (and their stored archives) after 7 days. */
export async function purgeJobs(ctx: AppContext, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - 7 * 86_400_000);
  const old = await ctx.db.select().from(jobs).where(lt(jobs.createdAt, cutoff));
  for (const job of old) {
    const keys = [
      ...((job.params as { sources?: { key: string }[] }).sources ?? []).map((s) => s.key),
      ...((job.result as { key?: string } | null)?.key
        ? [(job.result as { key: string }).key]
        : []),
    ];
    for (const key of keys) await ctx.storage.delete(key).catch(() => {});
  }
  if (old.length)
    await ctx.db.delete(jobs).where(
      inArray(
        jobs.id,
        old.map((j) => j.id),
      ),
    );
  return old.length;
}

const DAY_MS = 86_400_000;
/** How long finished sessions and invitations stay in the database (device history, audits). */
const ACCESS_KEPT_DAYS = 30;

/**
 * Rows that no longer give access to anything: sessions revoked or expired for a while,
 * invitations used or expired, and applications (OAuth clients) registered by an assistant that
 * never connected — registration is open to anyone, the table would otherwise only grow.
 */
export async function purgeStaleAccess(ctx: AppContext, now = new Date()) {
  const cutoff = new Date(now.getTime() - ACCESS_KEPT_DAYS * DAY_MS);
  const oldSessions = await ctx.db
    .delete(sessions)
    .where(or(lt(sessions.revokedAt, cutoff), lt(sessions.expiresAt, cutoff)))
    .returning({ id: sessions.id });
  const oldInvites = await ctx.db
    .delete(workspaceInvites)
    .where(or(lt(workspaceInvites.acceptedAt, cutoff), lt(workspaceInvites.expiresAt, cutoff)))
    .returning({ id: workspaceInvites.id });
  const unusedClients = await ctx.db
    .delete(oauthClients)
    .where(
      and(
        isNull(oauthClients.lastUsedAt),
        lt(oauthClients.createdAt, new Date(now.getTime() - DAY_MS)),
      ),
    )
    .returning({ id: oauthClients.id });
  return {
    sessions: oldSessions.length,
    invites: oldInvites.length,
    oauthClients: unusedClients.length,
  };
}

export async function runMaintenance(ctx: AppContext) {
  const reindexed = await reindexPages(ctx);
  const trash = await purgeTrash(ctx);
  // Versions first: files only referenced by expired versions become orphans.
  const versions = await purgeVersions(ctx);
  const orphans = await purgeOrphanFiles(ctx);
  const oldJobs = await purgeJobs(ctx);
  const access = await purgeStaleAccess(ctx);
  return { reindexed, trash, versions, orphans, jobs: oldJobs, access };
}
