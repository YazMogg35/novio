import { and, eq } from 'drizzle-orm';
import { users, workspaceMembers, workspaces, type Database } from '@novio/db';
import type { Workspace, WorkspaceRole } from '@novio/shared';
import type { AppContext } from '../../context';
import { forbidden, notFound } from '../../lib/errors';
import { uniqueSlug } from '../../lib/slug';
import { getInstanceSettings } from '../settings';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type DbOrTx = Database | Tx;

/**
 * Where accounts are created by invitation, only the administrators of the instance invite people
 * who have no account yet (a share or an invitation would otherwise let anyone create accounts).
 * People who already have an account can be invited or shared with by everyone, and public links
 * need no account at all.
 */
export async function assertMayInvite(
  ctx: AppContext,
  auth: { role: string },
  email: string,
): Promise<void> {
  if (auth.role === 'admin') return;
  if ((await getInstanceSettings(ctx)).registrationMode !== 'invite') return;
  const [existing] = await ctx.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email));
  if (!existing)
    throw forbidden(
      'Cette personne n’a pas encore de compte : seul un administrateur peut l’inviter. Pour lui montrer une page sans compte, utilisez un lien public.',
      'INVITE_ADMIN_ONLY',
    );
}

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
