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
