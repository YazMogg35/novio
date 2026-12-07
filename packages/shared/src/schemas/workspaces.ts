import { z } from 'zod';
import { idSchema, isoDate } from './common';

export const workspaceRole = z.enum(['owner', 'admin', 'member', 'guest']);
export type WorkspaceRole = z.infer<typeof workspaceRole>;

export const workspaceSchema = z.object({
  id: idSchema,
  name: z.string(),
  slug: z.string(),
  icon: z.string().nullable(),
  role: workspaceRole,
  /** Archived workspaces are hidden from the switcher (still reachable from the settings). */
  archivedAt: isoDate.nullable(),
  createdAt: isoDate,
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const createWorkspaceBody = z.object({
  name: z.string().trim().min(1).max(100),
  icon: z.string().max(32).nullable().optional(),
});
export type CreateWorkspaceBody = z.infer<typeof createWorkspaceBody>;

export const updateWorkspaceBody = createWorkspaceBody.extend({ archived: z.boolean() }).partial();
export type UpdateWorkspaceBody = z.infer<typeof updateWorkspaceBody>;

export const memberSchema = z.object({
  userId: idSchema,
  email: z.string(),
  name: z.string(),
  role: workspaceRole,
  joinedAt: isoDate,
});
export type Member = z.infer<typeof memberSchema>;

export const updateMemberBody = z.object({ role: workspaceRole.exclude(['owner']) });

export const createInviteBody = z.object({
  email: z.email().max(254),
  role: workspaceRole.exclude(['owner']).default('member'),
});
export type CreateInviteBody = z.infer<typeof createInviteBody>;

export const inviteSchema = z.object({
  id: idSchema,
  email: z.string(),
  role: workspaceRole,
  expiresAt: isoDate,
  createdAt: isoDate,
  /** Only present right after creation: the token is never stored in clear. */
  url: z.string().optional(),
  /** Whether an invitation e-mail was queued (SMTP configured). */
  emailSent: z.boolean().optional(),
});
export type Invite = z.infer<typeof inviteSchema>;

export const invitePreviewSchema = z.object({
  workspaceId: idSchema,
  /** Page shared through this invitation, if any (opened right after sign-up). */
  pageId: idSchema.nullable(),
  workspaceName: z.string(),
  email: z.string(),
  role: workspaceRole,
  expiresAt: isoDate,
});
export type InvitePreview = z.infer<typeof invitePreviewSchema>;

export const workspaceParams = z.object({ workspaceId: idSchema });
export const memberParams = z.object({ workspaceId: idSchema, userId: idSchema });
export const inviteTokenParams = z.object({ token: z.string().min(10).max(200) });

export const storageUsageSchema = z.object({
  totalBytes: z.number(),
  fileCount: z.number().int(),
  byKind: z.array(
    z.object({
      kind: z.enum(['image', 'video', 'audio', 'document', 'other']),
      bytes: z.number(),
      count: z.number().int(),
    }),
  ),
  largest: z.array(
    z.object({
      id: idSchema,
      filename: z.string(),
      size: z.number(),
      pageId: idSchema.nullable(),
      pageTitle: z.string().nullable(),
    }),
  ),
});
export type StorageUsage = z.infer<typeof storageUsageSchema>;
