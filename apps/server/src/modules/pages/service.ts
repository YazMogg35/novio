import { and, desc, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { databases, pageContents, pageMentions, pages } from '@novio/db';
import { v7 as uuidv7 } from 'uuid';
import {
  positionAfter,
  positionBetween,
  type PageSummary,
  type WorkspaceRole,
} from '@novio/shared';
import { forbidden, notFound } from '../../lib/errors';
import { getMemberRole, type DbOrTx } from '../workspaces/service';

export type PageRow = typeof pages.$inferSelect;

export type PageAccess = 'read' | 'edit';

/** SQL condition: the user can see the page (membership, visibility, explicit shares — see page_access()). */
export const visibleTo = (userId: string): SQL =>
  sql`page_access(${pages.id}, ${userId}) IS NOT NULL`;

export async function pageAccess(
  db: DbOrTx,
  pageId: string,
  userId: string,
): Promise<PageAccess | null> {
  const res = await db.execute<{ access: PageAccess | null }>(
    sql`SELECT page_access(${pageId}, ${userId}) AS access`,
  );
  return res.rows[0]?.access ?? null;
}

export function toSummary(p: PageRow): PageSummary {
  return {
    id: p.id,
    workspaceId: p.workspaceId,
    parentId: p.parentId,
    position: p.position,
    kind: p.kind,
    title: p.title,
    icon: p.icon,
    visibility: p.visibility,
    ownerId: p.ownerId,
    isTemplate: p.isTemplate,
    locked: p.locked,
    childrenOrder: p.childrenOrder,
    values: (p.dbValues ?? {}) as PageSummary['values'],
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

/** Workspace-level edits (creating root pages, uploading files): every role except guest. */
export const canEdit = (role: WorkspaceRole) => role !== 'guest';

/**
 * Loads a page the user can see. Pages that exist but are not visible yield 404 so that their
 * existence is not leaked.
 */
export async function loadPage(
  db: DbOrTx,
  pageId: string,
  userId: string,
  opts: { edit?: boolean; deleted?: boolean } = {},
): Promise<{ page: PageRow; role: WorkspaceRole; access: PageAccess }> {
  const [page] = await db.select().from(pages).where(eq(pages.id, pageId));
  const access = page ? await pageAccess(db, page.id, userId) : null;
  if (!page || !access) throw notFound('Page introuvable');
  const role = await getMemberRole(db, page.workspaceId, userId).catch(() => {
    throw notFound('Page introuvable');
  });
  const isDeleted = page.deletedAt !== null;
  if (opts.deleted === true && !isDeleted) throw notFound("Cette page n'est pas dans la corbeille");
  if (opts.deleted !== true && isDeleted) throw notFound('Page introuvable');
  if (opts.edit && access !== 'edit') throw forbidden('Accès en lecture seule');
  return { page, role, access };
}

/** Ids of the page and its descendants matching the optional extra condition, parents first. */
export async function subtreeIds(
  db: DbOrTx,
  rootId: string,
  childCondition: SQL = sql`TRUE`,
): Promise<string[]> {
  const res = await db.execute<{ id: string }>(sql`
    WITH RECURSIVE sub AS (
      SELECT id, 0 AS depth FROM pages WHERE id = ${rootId}
      UNION ALL
      SELECT p.id, s.depth + 1 FROM pages p JOIN sub s ON p.parent_id = s.id WHERE ${childCondition}
    )
    SELECT id FROM sub ORDER BY depth`);
  return res.rows.map((r) => r.id);
}

export async function ancestors(db: DbOrTx, pageId: string) {
  const res = await db.execute<{ id: string; title: string; icon: string | null }>(sql`
    WITH RECURSIVE anc AS (
      SELECT p.id, p.parent_id, p.title, p.icon, 0 AS depth
        FROM pages p WHERE p.id = (SELECT parent_id FROM pages WHERE id = ${pageId})
      UNION ALL
      SELECT p.id, p.parent_id, p.title, p.icon, a.depth + 1 FROM pages p JOIN anc a ON p.id = a.parent_id
    )
    SELECT id, title, icon FROM anc ORDER BY depth DESC`);
  return res.rows;
}

const siblingsOf = (
  workspaceId: string,
  parentId: string | null,
  userId: string,
  excludeId?: string,
) =>
  and(
    eq(pages.workspaceId, workspaceId),
    parentId ? eq(pages.parentId, parentId) : isNull(pages.parentId),
    isNull(pages.deletedAt),
    // Root pages are split into Private / Shared sections; children always share the parent's.
    parentId ? undefined : visibleTo(userId),
    excludeId ? ne(pages.id, excludeId) : undefined,
  );

export async function lastPosition(
  db: DbOrTx,
  workspaceId: string,
  parentId: string | null,
  userId: string,
  excludeId?: string,
): Promise<string | null> {
  const [row] = await db
    .select({ position: pages.position })
    .from(pages)
    .where(siblingsOf(workspaceId, parentId, userId, excludeId))
    .orderBy(desc(pages.position))
    .limit(1);
  return row?.position ?? null;
}

/** Computes the position for a page placed after `afterId` (null = first, undefined = last). */
export async function positionFor(
  db: DbOrTx,
  workspaceId: string,
  parentId: string | null,
  userId: string,
  afterId: string | null | undefined,
  excludeId?: string,
): Promise<string> {
  if (afterId === undefined) {
    return positionAfter(await lastPosition(db, workspaceId, parentId, userId, excludeId));
  }
  let lower: string | null = null;
  if (afterId !== null) {
    const [after] = await db
      .select({ position: pages.position })
      .from(pages)
      .where(and(eq(pages.id, afterId), siblingsOf(workspaceId, parentId, userId, excludeId)));
    if (!after) throw notFound('Page de référence introuvable parmi les pages sœurs');
    lower = after.position;
  }
  const [next] = await db
    .select({ position: pages.position })
    .from(pages)
    .where(
      and(
        siblingsOf(workspaceId, parentId, userId, excludeId),
        lower === null ? undefined : sql`${pages.position} > ${lower}`,
      ),
    )
    .orderBy(pages.position)
    .limit(1);
  return positionBetween(lower, next?.position ?? null);
}

export interface DuplicateOptions {
  /** Where to put the copy; defaults to right after the original. */
  target?: {
    parentId: string | null;
    position: string;
    visibility: PageRow['visibility'];
    ownerId: string | null;
  };
  /** Title of the copied root; defaults to "<title> (copie)". */
  rootTitle?: string;
  /** Instantiating a template: the copy is a normal page. */
  clearTemplate?: boolean;
}

/** Copies a subtree (parents first) with its content and returns the new root id. */
export async function duplicateSubtree(
  db: DbOrTx,
  root: PageRow,
  userId: string,
  opts: DuplicateOptions = {},
): Promise<string> {
  const ids = await subtreeIds(db, root.id, sql`p.deleted_at IS NULL`);
  const originals = await db.select().from(pages).where(inArray(pages.id, ids));
  const byId = new Map(originals.map((p) => [p.id, p]));
  const contents = await db.select().from(pageContents).where(inArray(pageContents.pageId, ids));
  const newIds = new Map(ids.map((id) => [id, uuidv7()]));

  const [nextSibling] = await db
    .select({ position: pages.position })
    .from(pages)
    .where(
      and(
        siblingsOf(root.workspaceId, root.parentId, userId),
        sql`${pages.position} > ${root.position}`,
      ),
    )
    .orderBy(pages.position)
    .limit(1);

  const now = new Date();
  const rows = ids.map((id) => {
    const p = byId.get(id)!;
    const isRoot = id === root.id;
    return {
      ...p,
      id: newIds.get(id)!,
      parentId: isRoot
        ? opts.target
          ? opts.target.parentId
          : p.parentId
        : newIds.get(p.parentId!)!,
      position: isRoot
        ? (opts.target?.position ?? positionBetween(p.position, nextSibling?.position ?? null))
        : p.position,
      title: isRoot ? (opts.rootTitle ?? `${p.title || 'Sans titre'} (copie)`) : p.title,
      ...(opts.target ? { visibility: opts.target.visibility, ownerId: opts.target.ownerId } : {}),
      isTemplate: opts.clearTemplate ? false : p.isTemplate,
      locked: false,
      // A copy is never a journal entry nor an application-managed page (unique per user).
      journalDate: null,
      systemRole: null,
      createdBy: userId,
      lastEditedBy: userId,
      searchVector: null,
      createdAt: now,
      updatedAt: now,
    };
  });
  await db.insert(pages).values(rows);
  if (contents.length > 0) {
    await db
      .insert(pageContents)
      .values(contents.map((c) => ({ ...c, pageId: newIds.get(c.pageId)!, updatedAt: now })));
  }
  const schemas = await db.select().from(databases).where(inArray(databases.pageId, ids));
  if (schemas.length > 0) {
    await db
      .insert(databases)
      .values(schemas.map((d) => ({ ...d, pageId: newIds.get(d.pageId)!, updatedAt: now })));
  }
  // Mentions already present in the copied content must not notify people again.
  const mentions = await db.select().from(pageMentions).where(inArray(pageMentions.pageId, ids));
  if (mentions.length > 0) {
    await db
      .insert(pageMentions)
      .values(mentions.map((m) => ({ pageId: newIds.get(m.pageId)!, userId: m.userId })))
      .onConflictDoNothing();
  }
  return newIds.get(root.id)!;
}
