import { and, eq } from 'drizzle-orm';
import { workspaceMembers, workspaces, type Database } from '@novio/db';
import type { Workspace, WorkspaceRole } from '@novio/shared';
import { forbidden, notFound } from '../../lib/errors';
import { uniqueSlug } from '../../lib/slug';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type DbOrTx = Database | Tx;

export const ROLE_RANK: Record<WorkspaceRole, number> = { guest: 0, member: 1, admin: 2, owner: 3 };

export function toWorkspaceDto(w: typeof workspaces.$inferSelect, role: WorkspaceRole): Workspace {
  return {
    id: w.id,
    name: w.name,
    slug: w.slug,
    icon: w.icon,
    role,
    archivedAt: w.archivedAt?.toISOString() ?? null,
    createdAt: w.createdAt.toISOString(),
  };
}

export async function createWorkspace(
  db: DbOrTx,
  userId: string,
  name: string,
  icon: string | null = null,
): Promise<Workspace> {
  const [ws] = await db
    .insert(workspaces)
    .values({ name, icon, slug: uniqueSlug(name), createdBy: userId })
    .returning();
  await db.insert(workspaceMembers).values({ workspaceId: ws!.id, userId, role: 'owner' });
  return toWorkspaceDto(ws!, 'owner');
}

/** Returns the caller's role in the workspace, throwing 404 if they are not a member. */
export async function getMemberRole(
  db: DbOrTx,
  workspaceId: string,
  userId: string,
): Promise<WorkspaceRole> {
  const [row] = await db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  if (!row) throw notFound('Espace de travail introuvable');
  return row.role;
}

export async function requireRole(
  db: DbOrTx,
  workspaceId: string,
  userId: string,
  min: WorkspaceRole,
): Promise<WorkspaceRole> {
  const role = await getMemberRole(db, workspaceId, userId);
  if (ROLE_RANK[role] < ROLE_RANK[min]) throw forbidden();
  return role;
}
