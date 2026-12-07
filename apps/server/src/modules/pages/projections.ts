import { and, eq, inArray } from 'drizzle-orm';
import { pageContents, pageLinks, pages } from '@novio/db';
import type { ExtractedContent } from '../../collab/extract';
import type { DbOrTx } from '../workspaces/service';

/**
 * Writes the projections derived from a page's Yjs document: plain text (→ search vector via
 * trigger), referenced files and outgoing page links. Used by the collaboration server on each
 * store and by the worker's re-indexing job.
 */
export async function saveProjections(
  tx: DbOrTx,
  page: { id: string; workspaceId: string },
  extracted: ExtractedContent,
  ydoc?: Buffer,
) {
  const values = {
    contentText: extracted.text,
    fileIds: extracted.fileIds,
    updatedAt: new Date(),
    ...(ydoc ? { ydoc } : {}),
  };
  await tx
    .insert(pageContents)
    .values({ pageId: page.id, ...values })
    .onConflictDoUpdate({ target: pageContents.pageId, set: values });
  await tx.delete(pageLinks).where(eq(pageLinks.sourcePageId, page.id));
  if (extracted.pageLinks.length) {
    // Only link to pages that exist in the same workspace.
    const existing = await tx
      .select({ id: pages.id })
      .from(pages)
      .where(and(inArray(pages.id, extracted.pageLinks), eq(pages.workspaceId, page.workspaceId)));
    if (existing.length) {
      await tx
        .insert(pageLinks)
        .values(existing.map((t) => ({ sourcePageId: page.id, targetPageId: t.id })))
        .onConflictDoNothing();
    }
  }
}
