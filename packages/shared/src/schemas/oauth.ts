import { z } from 'zod';
import { idSchema } from './common';

/** OAuth client (AI assistant) shown on the consent page of the MCP connector. */
export const oauthClientSchema = z.object({
  id: idSchema,
  name: z.string(),
  redirectUris: z.array(z.string()),
});
export type OAuthClient = z.infer<typeof oauthClientSchema>;

/** Answer of the consent page (parameters of the authorization request + the user's choice). */
export const oauthAuthorizeBody = z.object({
  clientId: idSchema,
  redirectUri: z.string().max(2000),
  /** PKCE (S256 only): base64url of the SHA-256 of the client's verifier. */
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  codeChallengeMethod: z.literal('S256'),
  state: z.string().max(2000).optional(),
  approve: z.boolean(),
});
export type OAuthAuthorizeBody = z.infer<typeof oauthAuthorizeBody>;

/** Access of an MCP connection (AI assistant) to a type of content of a workspace. */
export const mcpAccess = z.enum(['none', 'read', 'write']);
export type McpAccess = z.infer<typeof mcpAccess>;

/** Types of content: pages and folders, journal, databases (and their rows), meeting notes. */
export const MCP_CATEGORIES = ['pages', 'journal', 'databases', 'meetings'] as const;
export type McpCategory = (typeof MCP_CATEGORIES)[number];

export const mcpCategoryAccess = z.object({
  pages: mcpAccess,
  journal: mcpAccess,
  databases: mcpAccess,
  meetings: mcpAccess,
});
export type McpCategoryAccess = z.infer<typeof mcpCategoryAccess>;

export const mcpPermissions = z.object({
  /** Workspaces without their own entry, including those created later. */
  default: mcpCategoryAccess,
  workspaces: z.record(idSchema, mcpCategoryAccess),
});
export type McpPermissions = z.infer<typeof mcpPermissions>;

/** Connections authorized before per-workspace rights existed keep the user's full access. */
export const FULL_MCP_PERMISSIONS: McpPermissions = {
  default: { pages: 'write', journal: 'write', databases: 'write', meetings: 'write' },
  workspaces: {},
};

export function mcpAccessFor(
  permissions: McpPermissions,
  workspaceId: string,
  category: McpCategory,
): McpAccess {
  return (permissions.workspaces[workspaceId] ?? permissions.default)[category];
}

/** Whether `access` allows `needed` (write implies read). */
export const mcpAllows = (access: McpAccess, needed: 'read' | 'write') =>
  needed === 'read' ? access !== 'none' : access === 'write';
