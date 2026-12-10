import { and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { files, pages, users, workspaceInvites, workspaceMembers, workspaces } from '@novio/db';
import {
  createInviteBody,
  createWorkspaceBody,
  errorResponse,
  inviteSchema,
  inviteTokenParams,
  invitePreviewSchema,
  memberParams,
  memberSchema,
  updateMemberBody,
  updateWorkspaceBody,
  workspaceParams,
  workspaceSchema,
  storageUsageSchema,
  type StorageUsage,
  type WorkspaceRole,
} from '@novio/shared';
import type { AppContext } from '../../context';
import { randomToken, sha256 } from '../../lib/crypto';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { publishPageEvent, publishUserEvent, publishWorkspaceEvent } from '../../lib/events';
import { STORAGE_DELETE_JOB } from '../../lib/jobs';
import { mailTemplates } from '../../lib/mail-templates';
import { noContent } from '../../lib/schemas';
import { grantInvitePage } from '../pages/permissions';
import { requireAuth } from '../../plugins/auth';
import {
  ROLE_RANK,
  assertMayInvite,
  createWorkspace,
  getMemberRole,
  requireRole,
  toWorkspaceDto,
} from './service';

const INVITE_TTL_DAYS = 7;

export function workspaceRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['workspaces'];

    /** A role change or removal changes what that person can see: refresh their views. */
    const memberChanged = async (workspaceId: string, userId: string) => {
      await publishUserEvent(ctx.redis, [userId], { type: 'workspaces-changed' });
      await publishWorkspaceEvent(ctx.redis, workspaceId, { type: 'pages-changed', pageIds: [] });
      // Documents open in real time: access is evaluated again.
      await publishPageEvent(ctx.redis, { type: 'users-changed', userIds: [userId] });
    };

    app.get(
      '/',
      {
        schema: {
          tags,
          summary: 'Mes espaces de travail',
          response: { 200: z.array(workspaceSchema) },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const rows = await ctx.db
          .select({ w: workspaces, role: workspaceMembers.role })
          .from(workspaceMembers)
          .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
          .where(eq(workspaceMembers.userId, userId))
          .orderBy(asc(workspaceMembers.joinedAt));
        return rows.map((r) => toWorkspaceDto(r.w, r.role));
      },
    );

    app.post(
      '/',
      {
        schema: {
          tags,
          summary: 'Créer un espace de travail',
          body: createWorkspaceBody,
          response: { 201: workspaceSchema },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        reply.code(201);
        return createWorkspace(ctx.db, userId, req.body.name, req.body.icon ?? null);
      },
    );

    app.get(
      '/:workspaceId',
      {
        schema: {
          tags,
          params: workspaceParams,
          response: { 200: workspaceSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const role = await getMemberRole(ctx.db, req.params.workspaceId, requireAuth(req).userId);
        const [ws] = await ctx.db
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, req.params.workspaceId));
        return toWorkspaceDto(ws!, role);
      },
    );

    app.patch(
      '/:workspaceId',
      {
        schema: {
          tags,
          summary: 'Renommer, changer l’icône, archiver / désarchiver (admin)',
          params: workspaceParams,
          body: updateWorkspaceBody,
          response: { 200: workspaceSchema },
        },
      },
      async (req) => {
        const role = await requireRole(
          ctx.db,
          req.params.workspaceId,
          requireAuth(req).userId,
          'admin',
        );
        const { archived, ...changes } = req.body;
        const values = {
          ...changes,
          ...(archived !== undefined ? { archivedAt: archived ? new Date() : null } : {}),
        };
        // Nothing to change: the workspace as it is.
        const [ws] = Object.values(values).some((v) => v !== undefined)
          ? await ctx.db
              .update(workspaces)
              .set(values)
              .where(eq(workspaces.id, req.params.workspaceId))
              .returning()
          : await ctx.db.select().from(workspaces).where(eq(workspaces.id, req.params.workspaceId));
        await publishWorkspaceEvent(ctx.redis, req.params.workspaceId, {
          type: 'workspace-changed',
        });
        return toWorkspaceDto(ws!, role);
      },
    );

    app.get(
      '/:workspaceId/storage',
      {
        schema: {
          tags,
          summary: 'Espace de stockage utilisé par les fichiers de l’espace',
          params: workspaceParams,
          response: { 200: storageUsageSchema },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        await requireRole(ctx.db, req.params.workspaceId, userId, 'member');
        const kindOf = sql<string>`CASE
          WHEN ${files.mime} LIKE 'image/%' THEN 'image'
          WHEN ${files.mime} LIKE 'video/%' THEN 'video'
          WHEN ${files.mime} LIKE 'audio/%' THEN 'audio'
          WHEN ${files.mime} IN ('application/pdf', 'text/plain', 'text/markdown', 'text/csv')
            OR ${files.mime} LIKE 'application/vnd.%' OR ${files.mime} LIKE 'application/msword%' THEN 'document'
          ELSE 'other' END`;
        const where = and(eq(files.workspaceId, req.params.workspaceId), isNull(files.deletedAt));
        const groups = await ctx.db
          .select({
            kind: kindOf,
            bytes: sql<number>`COALESCE(SUM(${files.size}), 0)::float8`,
            count: sql<number>`COUNT(*)::int`,
          })
          .from(files)
          .where(where)
          .groupBy(kindOf);
        const largest = await ctx.db
          .select({
            id: files.id,
            filename: files.filename,
            size: files.size,
            pageId: files.pageId,
            pageTitle: pages.title,
          })
          .from(files)
          .leftJoin(pages, eq(pages.id, files.pageId))
          // Names only for files of pages the member can open (totals cover the whole workspace).
          .where(
            and(
              where,
              sql`(${files.pageId} IS NULL OR page_access(${files.pageId}, ${userId}) IS NOT NULL)`,
            ),
          )
          .orderBy(desc(files.size))
          .limit(10);
        return {
          totalBytes: groups.reduce((n, g) => n + Number(g.bytes), 0),
          fileCount: groups.reduce((n, g) => n + Number(g.count), 0),
          byKind: groups.map((g) => ({
            kind: g.kind as StorageUsage['byKind'][number]['kind'],
            bytes: Number(g.bytes),
            count: Number(g.count),
          })),
          largest: largest.map((f) => ({ ...f, size: Number(f.size) })),
        };
      },
    );

    app.delete(
      '/:workspaceId',
      {
        schema: {
          tags,
          summary: 'Supprimer (propriétaire)',
          params: workspaceParams,
          response: { 204: noContent },
        },
      },
      async (req, reply) => {
        const me = requireAuth(req).userId;
        const { workspaceId } = req.params;
        await requireRole(ctx.db, workspaceId, me, 'owner');
        const mine = await ctx.db.$count(workspaceMembers, eq(workspaceMembers.userId, me));
        if (mine <= 1) {
          throw badRequest('Vous devez conserver au moins un espace de travail', 'LAST_WORKSPACE');
        }
        const members = await ctx.db
          .select({ id: workspaceMembers.userId })
          .from(workspaceMembers)
          .where(eq(workspaceMembers.workspaceId, workspaceId));
        const stored = await ctx.db
          .select({ key: files.storageKey })
          .from(files)
          .where(eq(files.workspaceId, workspaceId));
        await ctx.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
        // Stored objects are removed in the background (rows are gone with the workspace).
        if (stored.length) {
          await ctx.queue.add(
            STORAGE_DELETE_JOB,
            { keys: stored.map((f) => f.key) },
            { attempts: 5, backoff: { type: 'exponential', delay: 30_000 } },
          );
        }
        await publishUserEvent(
          ctx.redis,
          members.map((m) => m.id),
          { type: 'workspaces-changed' },
        );
        reply.code(204).send(null);
      },
    );

    // ---------------------------------------------------------------- members

    app.get(
      '/:workspaceId/members',
      { schema: { tags, params: workspaceParams, response: { 200: z.array(memberSchema) } } },
      async (req) => {
        const me = requireAuth(req).userId;
        const role = await getMemberRole(ctx.db, req.params.workspaceId, me);
        const rows = await ctx.db
          .select({ m: workspaceMembers, u: users })
          .from(workspaceMembers)
          .innerJoin(users, eq(users.id, workspaceMembers.userId))
          .where(eq(workspaceMembers.workspaceId, req.params.workspaceId))
          .orderBy(asc(workspaceMembers.joinedAt));
        return rows.map(({ m, u }) => ({
          userId: u.id,
          // Guests see who is who (mentions, people in a database), not the addresses of the team.
          email: role === 'guest' && u.id !== me ? '' : u.email,
          name: u.name,
          role: m.role,
          joinedAt: m.joinedAt.toISOString(),
        }));
      },
    );

    app.patch(
      '/:workspaceId/members/:userId',
      {
        schema: {
          tags,
          summary: 'Changer le rôle d’un membre (admin)',
          params: memberParams,
          body: updateMemberBody,
          response: { 200: memberSchema, 403: errorResponse },
        },
      },
      async (req) => {
        const { workspaceId, userId } = req.params;
        await requireRole(ctx.db, workspaceId, requireAuth(req).userId, 'admin');
        const target = await getMemberRole(ctx.db, workspaceId, userId);
        if (target === 'owner') throw forbidden('Le rôle du propriétaire ne peut pas être modifié');
        const [m] = await ctx.db
          .update(workspaceMembers)
          .set({ role: req.body.role })
          .where(
            and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
          )
          .returning();
        const [u] = await ctx.db.select().from(users).where(eq(users.id, userId));
        await memberChanged(workspaceId, userId);
        return {
          userId,
          email: u!.email,
          name: u!.name,
          role: m!.role,
          joinedAt: m!.joinedAt.toISOString(),
        };
      },
    );

    app.delete(
      '/:workspaceId/members/:userId',
      {
        schema: {
          tags,
          summary: 'Retirer un membre (admin) ou quitter l’espace',
          params: memberParams,
          response: { 204: noContent, 403: errorResponse },
        },
      },
      async (req, reply) => {
        const { workspaceId, userId } = req.params;
        const me = requireAuth(req).userId;
        if (userId !== me) await requireRole(ctx.db, workspaceId, me, 'admin');
        const target = await getMemberRole(ctx.db, workspaceId, userId);
        if (target === 'owner') throw forbidden('Le propriétaire ne peut pas quitter son espace');
        await ctx.db
          .delete(workspaceMembers)
          .where(
            and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
          );
        await memberChanged(workspaceId, userId);
        reply.code(204).send(null);
      },
    );

    // ---------------------------------------------------------------- invitations

    const toInviteDto = (i: typeof workspaceInvites.$inferSelect, url?: string) => ({
      id: i.id,
      email: i.email,
      role: i.role,
      expiresAt: i.expiresAt.toISOString(),
      createdAt: i.createdAt.toISOString(),
      ...(url ? { url } : {}),
    });

    app.get(
      '/:workspaceId/invites',
      {
        schema: {
          tags,
          summary: 'Invitations en attente (admin)',
          params: workspaceParams,
          response: { 200: z.array(inviteSchema) },
        },
      },
      async (req) => {
        await requireRole(ctx.db, req.params.workspaceId, requireAuth(req).userId, 'admin');
        const rows = await ctx.db
          .select()
          .from(workspaceInvites)
          .where(
            and(
              eq(workspaceInvites.workspaceId, req.params.workspaceId),
              isNull(workspaceInvites.acceptedAt),
              gt(workspaceInvites.expiresAt, new Date()),
            ),
          );
        return rows.map((r) => toInviteDto(r));
      },
    );

    app.post(
      '/:workspaceId/invites',
      {
        schema: {
          tags,
          summary: 'Inviter une personne (renvoie le lien d’invitation)',
          params: workspaceParams,
          body: createInviteBody,
          response: { 201: inviteSchema },
        },
      },
      async (req, reply) => {
        const auth = requireAuth(req);
        const me = auth.userId;
        await requireRole(ctx.db, req.params.workspaceId, me, 'admin');
        await assertMayInvite(ctx, auth, req.body.email);
        const token = randomToken(24);
        const [invite] = await ctx.db
          .insert(workspaceInvites)
          .values({
            workspaceId: req.params.workspaceId,
            email: req.body.email,
            role: req.body.role,
            tokenHash: sha256(token),
            invitedBy: me,
            expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000),
          })
          .returning();
        const url = `${ctx.config.PUBLIC_URL}/invite/${token}`;
        let emailSent = false;
        if (ctx.mailer.enabled) {
          const [inviter] = await ctx.db.select().from(users).where(eq(users.id, me));
          const [ws] = await ctx.db
            .select()
            .from(workspaces)
            .where(eq(workspaces.id, req.params.workspaceId));
          // The invitee may not have an account yet: use the inviter's language.
          const lang = inviter?.locale === 'en' ? 'en' : 'fr';
          await ctx.mailer
            .send(
              mailTemplates.invite(lang, req.body.email, ctx.config.PUBLIC_URL, {
                inviter: inviter!.name,
                workspace: ws!.name,
                url,
              }),
            )
            .then(() => (emailSent = true))
            .catch((err: unknown) => req.log.error({ err }, 'invite e-mail not queued'));
        }
        reply.code(201);
        return { ...toInviteDto(invite!, url), emailSent };
      },
    );

    app.delete(
      '/:workspaceId/invites/:inviteId',
      {
        schema: {
          tags,
          summary: 'Révoquer une invitation',
          params: workspaceParams.extend({ inviteId: z.uuid() }),
          response: { 204: noContent },
        },
      },
      async (req, reply) => {
        await requireRole(ctx.db, req.params.workspaceId, requireAuth(req).userId, 'admin');
        await ctx.db
          .delete(workspaceInvites)
          .where(
            and(
              eq(workspaceInvites.id, req.params.inviteId),
              eq(workspaceInvites.workspaceId, req.params.workspaceId),
            ),
          );
        reply.code(204).send(null);
      },
    );
  };
}

/** Public preview + acceptance of invitation links (`/api/invites/:token`). */
export function inviteRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    const tags = ['workspaces'];
    const findInvite = async (token: string) => {
      const [row] = await ctx.db
        .select({ i: workspaceInvites, w: workspaces })
        .from(workspaceInvites)
        .innerJoin(workspaces, eq(workspaces.id, workspaceInvites.workspaceId))
        .where(
          and(
            eq(workspaceInvites.tokenHash, sha256(token)),
            isNull(workspaceInvites.acceptedAt),
            gt(workspaceInvites.expiresAt, new Date()),
          ),
        );
      if (!row) throw notFound('Invitation invalide ou expirée', 'INVALID_INVITE');
      return row;
    };

    app.get(
      '/:token',
      {
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
        schema: {
          tags,
          summary: 'Aperçu d’une invitation',
          params: inviteTokenParams,
          response: { 200: invitePreviewSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const { i, w } = await findInvite(req.params.token);
        return {
          workspaceId: w.id,
          pageId: i.pageId,
          workspaceName: w.name,
          email: i.email,
          role: i.role,
          expiresAt: i.expiresAt.toISOString(),
        };
      },
    );

    app.post(
      '/:token/accept',
      {
        onRequest: app.authenticate,
        schema: {
          tags,
          summary: 'Accepter une invitation',
          params: inviteTokenParams,
          response: { 200: workspaceSchema, 400: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { i, w } = await findInvite(req.params.token);
        const [user] = await ctx.db.select().from(users).where(eq(users.id, userId));
        if (user!.email.toLowerCase() !== i.email.toLowerCase()) {
          throw badRequest(
            'Cette invitation a été envoyée à une autre adresse e-mail',
            'INVITE_EMAIL_MISMATCH',
          );
        }
        await ctx.db.transaction(async (tx) => {
          await tx
            .insert(workspaceMembers)
            .values({ workspaceId: w.id, userId, role: i.role })
            .onConflictDoNothing();
          // Already there with a lower role (a guest invited as a member): the invitation raises it.
          const lower = (Object.keys(ROLE_RANK) as WorkspaceRole[]).filter(
            (role) => ROLE_RANK[role] < ROLE_RANK[i.role],
          );
          if (lower.length > 0)
            await tx
              .update(workspaceMembers)
              .set({ role: i.role })
              .where(
                and(
                  eq(workspaceMembers.workspaceId, w.id),
                  eq(workspaceMembers.userId, userId),
                  inArray(workspaceMembers.role, lower),
                ),
              );
          await tx
            .update(workspaceInvites)
            .set({ acceptedAt: new Date(), acceptedBy: userId })
            .where(eq(workspaceInvites.id, i.id));
          await grantInvitePage(tx, i, userId);
        });
        return toWorkspaceDto(w, await getMemberRole(ctx.db, w.id, userId));
      },
    );
  };
}
