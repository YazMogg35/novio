import { sql } from 'drizzle-orm';
import {
  jsonb,
  bigint,
  boolean,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { bytea, citext, createdAt, id, updatedAt } from './types';

export const instanceRoleEnum = pgEnum('instance_role', ['admin', 'member']);
/** "mcp": an AI assistant (Claude, ChatGPT…) connected through OAuth to the MCP endpoint. */
export const deviceTypeEnum = pgEnum('device_type', ['web', 'ios', 'android', 'mcp']);

export const users = pgTable('users', {
  id: id(),
  email: citext('email').notNull().unique(),
  name: text('name').notNull(),
  avatarFileId: uuid('avatar_file_id'),
  passwordHash: text('password_hash'),
  instanceRole: instanceRoleEnum('instance_role').notNull().default('member'),
  locale: text('locale').notNull().default('fr'),
  theme: text('theme').notNull().default('system'),
  /** Personal preferences (journal template, editor settings…), see userPreferences in @novio/shared. */
  preferences: jsonb('preferences').$type<Record<string, unknown>>().notNull().default({}),
  /** AES-256-GCM encrypted TOTP secret (set during setup, active once totp_enabled_at is set). */
  totpSecretEnc: bytea('totp_secret_enc'),
  totpEnabledAt: timestamp('totp_enabled_at', { withTimezone: true }),
  disabledAt: timestamp('disabled_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const userIdentities = pgTable(
  'user_identities',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('user_identities_provider_subject').on(t.provider, t.subject)],
);

export const recoveryCodes = pgTable(
  'recovery_codes',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('recovery_codes_user').on(t.userId)],
);

/**
 * One row per signed-in device. The refresh token is `<session id>.<secret>`; only a SHA-256
 * of the secret is stored. The previous hash is kept to detect reuse of a rotated token.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceName: text('device_name').notNull(),
    deviceType: deviceTypeEnum('device_type').notNull().default('web'),
    userAgent: text('user_agent'),
    ip: text('ip'),
    refreshHash: text('refresh_hash').notNull(),
    prevRefreshHash: text('prev_refresh_hash'),
    refreshRotatedAt: timestamp('refresh_rotated_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** MCP connection (device_type = 'mcp'): access per workspace and type of content; null = all. */
    mcpPermissions: jsonb('mcp_permissions').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [
    index('sessions_user_active')
      .on(t.userId)
      .where(sql`revoked_at IS NULL`),
  ],
);

/** WebAuthn credentials (passkeys). `credential_id` is the base64url credential id. */
export const userPasskeys = pgTable(
  'user_passkeys',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull().unique(),
    publicKey: bytea('public_key').notNull(),
    counter: bigint('counter', { mode: 'number' }).notNull().default(0),
    transports: text('transports').array().notNull().default([]),
    deviceType: text('device_type').notNull(),
    backedUp: boolean('backed_up').notNull().default(false),
    name: text('name').notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('user_passkeys_user').on(t.userId)],
);

/**
 * OAuth clients registered dynamically (RFC 7591) by AI assistants to reach the MCP endpoint.
 * Public clients (PKCE, no secret): the grant itself is a session of the user (device type "mcp").
 */
export const oauthClients = pgTable('oauth_clients', {
  id: id(),
  name: text('name').notNull(),
  redirectUris: jsonb('redirect_uris').$type<string[]>().notNull(),
  /** Last consent or token obtained through it; registrations never used are purged. */
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  createdAt: createdAt(),
});
