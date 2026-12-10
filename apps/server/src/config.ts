import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === '' ? undefined : v));

/** Online draw.io editor (diagrams.net), used when DRAWIO_URL is not set. */
export const DRAWIO_ONLINE = 'https://embed.diagrams.net';

const configSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().default(3000),
    COLLAB_PORT: z.coerce.number().int().default(3001),
    WORKER_HEALTH_PORT: z.coerce.number().int().default(3002),
    PUBLIC_URL: z.url(),
    /** Fastify trustProxy value: "true", a hop count, or comma-separated IPs/CIDRs/keywords. */
    TRUST_PROXY: z.string().default('loopback,linklocal,uniquelocal'),
    CORS_ORIGINS: z.string().default(''),

    DATABASE_URL: z
      .string()
      .min(1)
      .refine((url) => !/:change-me@/i.test(url), 'Mot de passe PostgreSQL d’exemple : changez-le'),
    REDIS_URL: z.string().min(1),
    MIGRATE_ON_START: bool.default(true),

    // A placeholder left as is would be a signing key known to everyone.
    JWT_SECRET: z
      .string()
      .min(32, 'JWT_SECRET doit contenir au moins 32 caractères')
      .refine(
        (secret) => !/^change[-_ ]?me/i.test(secret),
        'JWT_SECRET est une valeur d’exemple : générez-en une (openssl rand -base64 48)',
      ),
    MASTER_KEY: z.string().min(1),
    ACCESS_TOKEN_TTL: z.coerce.number().int().min(60).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(30),
    DEFAULT_REGISTRATION_MODE: z.enum(['open', 'invite']).default('invite'),
    LOGIN_MAX_FAILURES: z.coerce.number().int().min(1).default(5),
    LOGIN_LOCK_MINUTES: z.coerce.number().int().min(1).default(15),
    RATE_LIMIT_AUTH_PER_MINUTE: z.coerce.number().int().min(1).default(10),
    RATE_LIMIT_GLOBAL_PER_MINUTE: z.coerce.number().int().min(1).default(1200),

    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    FILES_DIR: z.string().default('/data/files'),
    S3_ENDPOINT: optionalString,
    S3_REGION: z.string().default('us-east-1'),
    S3_BUCKET: optionalString,
    S3_ACCESS_KEY_ID: optionalString,
    S3_SECRET_ACCESS_KEY: optionalString,
    S3_FORCE_PATH_STYLE: bool.default(true),
    MAX_UPLOAD_MB: z.coerce.number().int().min(1).default(25),
    /** Maximum size of a Markdown import (one or several files / .zip). */
    MAX_IMPORT_MB: z.coerce.number().int().min(1).default(200),
    /** Size limit of a meeting recording (about 30 MB per hour of Opus audio). */
    MAX_MEETING_MB: z.coerce.number().int().min(1).default(500),

    OIDC_ENABLED: bool.default(false),
    OIDC_NAME: z.string().default('SSO'),
    OIDC_ISSUER: optionalString,
    OIDC_CLIENT_ID: optionalString,
    OIDC_CLIENT_SECRET: optionalString,
    OIDC_SCOPES: z.string().default('openid email profile'),
    OIDC_AUTO_REGISTER: bool.default(true),
    OIDC_ALLOW_EMAIL_LINKING: bool.default(false),
    /** Create accounts only when the provider states that the e-mail address was verified. */
    OIDC_REQUIRE_VERIFIED_EMAIL: bool.default(false),

    WEBAUTHN_RP_NAME: z.string().default('Novio'),
    /** Defaults to the PUBLIC_URL host name. Must be a domain (IP addresses are not allowed by WebAuthn). */
    WEBAUTHN_RP_ID: optionalString,
    /** Extra accepted origins, e.g. Android app origins "android:apk-key-hash:…" (comma-separated). */
    WEBAUTHN_EXTRA_ORIGINS: z.string().default(''),

    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().int().default(587),
    /** true = implicit TLS (port 465); false = STARTTLS when offered (port 587/25). */
    SMTP_SECURE: bool.default(false),
    SMTP_USER: optionalString,
    SMTP_PASSWORD: optionalString,
    SMTP_FROM: z.string().default('Novio <novio@localhost>'),
    SMTP_TLS_REJECT_UNAUTHORIZED: bool.default(true),

    /** Pages stay this many days in the trash before being deleted for good (0 = never). */
    TRASH_RETENTION_DAYS: z.coerce.number().int().min(0).default(30),
    /** Uploaded files no longer referenced anywhere are deleted after this delay. */
    ORPHAN_FILE_GRACE_HOURS: z.coerce.number().int().min(1).default(24),
    /** Minimum delay between two automatic snapshots of a page (version history). */
    VERSION_INTERVAL_MINUTES: z.coerce.number().int().min(1).default(10),
    /** How often open collaboration connections are checked again (session, access to the page). */
    COLLAB_RECHECK_SECONDS: z.coerce.number().int().min(1).default(30),
    /** Snapshots older than this are deleted by the daily maintenance (0 = keep forever). */
    VERSION_RETENTION_DAYS: z.coerce.number().int().min(0).default(90),
    /** Daily maintenance (trash purge, file clean-up), cron syntax, timezone TZ. */
    MAINTENANCE_CRON: z.string().default('30 4 * * *'),

    /** Master switch: false disables every AI feature, whatever the administration settings. */
    AI_ENABLED: bool.default(true),

    /**
     * draw.io editor of the "draw.io diagram" block, on another origin than Novio (it runs in a
     * frame of the page): the online editor of diagrams.net by default, or one's own (official
     * image jgraph/drawio). "off": no draw.io block.
     */
    DRAWIO_URL: z
      .string()
      .optional()
      .transform((v): string | null => {
        const value = v?.trim() ?? '';
        if (value === '') return DRAWIO_ONLINE;
        return /^(off|false|no|0|none)$/i.test(value) ? null : value.replace(/\/+$/, '');
      })
      .refine(
        (v) => v === null || /^https?:\/\/[^/]+/.test(v),
        'DRAWIO_URL : adresse http(s) attendue',
      ),
    /** Interactive API documentation on /api/docs: off unless asked for. */
    SWAGGER_ENABLED: bool.default(false),
  })
  .superRefine((c, ctx) => {
    if (c.STORAGE_DRIVER === 's3' && !c.S3_BUCKET) {
      ctx.addIssue({
        code: 'custom',
        path: ['S3_BUCKET'],
        message: 'requis avec STORAGE_DRIVER=s3',
      });
    }
    if (c.OIDC_ENABLED && (!c.OIDC_ISSUER || !c.OIDC_CLIENT_ID)) {
      ctx.addIssue({
        code: 'custom',
        path: ['OIDC_ISSUER'],
        message: 'OIDC_ISSUER et OIDC_CLIENT_ID sont requis avec OIDC_ENABLED=true',
      });
    }
  });

export type Config = z.infer<typeof configSchema> & {
  publicOrigin: string;
  secureCookies: boolean;
  corsOrigins: string[];
  mailEnabled: boolean;
  webauthn: { rpId: string; rpName: string; origins: string[] };
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Configuration invalide :\n${lines.join('\n')}`);
  }
  const c = parsed.data;
  const publicUrl = new URL(c.PUBLIC_URL);
  const publicOrigin = publicUrl.origin;
  const list = (v: string) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  return {
    ...c,
    PUBLIC_URL: c.PUBLIC_URL.replace(/\/+$/, ''),
    publicOrigin,
    secureCookies: publicOrigin.startsWith('https://'),
    corsOrigins: [publicOrigin, ...list(c.CORS_ORIGINS)],
    mailEnabled: Boolean(c.SMTP_HOST),
    webauthn: {
      rpId: c.WEBAUTHN_RP_ID ?? publicUrl.hostname,
      rpName: c.WEBAUTHN_RP_NAME,
      origins: [publicOrigin, ...list(c.WEBAUTHN_EXTRA_ORIGINS)],
    },
  };
}

/** Parses TRUST_PROXY into the value accepted by Fastify's `trustProxy` option. */
export function trustProxyValue(raw: string): boolean | string {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  // Fastify also accepts a hop count at runtime, though its typings omit it.
  if (/^\d+$/.test(raw)) return Number(raw) as unknown as string;
  return raw;
}
