import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, inject } from 'vitest';
import type { AuthTokensResponse } from '@novio/shared';
import { buildApp, type App } from '../src/app';
import { loadConfig } from '../src/config';
import { createContext, type AppContext } from '../src/context';
import { MemoryMailer } from '../src/lib/mail';

export const TEST_PASSWORD = 'motdepasse-solide-42';

export function testConfig(overrides: Record<string, string> = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'error',
    PUBLIC_URL: 'http://novio.test',
    DATABASE_URL: inject('databaseUrl'),
    REDIS_URL: inject('redisUrl'),
    JWT_SECRET: 'test-secret-test-secret-test-secret-123',
    MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
    FILES_DIR: mkdtempSync(join(tmpdir(), 'novio-files-')),
    SWAGGER_ENABLED: 'true',
    RATE_LIMIT_AUTH_PER_MINUTE: '1000',
    RATE_LIMIT_GLOBAL_PER_MINUTE: '100000',
    ...overrides,
  });
}

export interface TestEnv {
  app: App;
  ctx: AppContext;
  /** Set when the app was built with `{ mail: true }`. */
  mail: MemoryMailer;
}

/** Builds an app per test file and wipes the database + Redis before each test. */
export function setupTestApp(
  overrides: Record<string, string> = {},
  opts: { mail?: boolean } = {},
): TestEnv {
  const env = {} as TestEnv;
  beforeEach(async () => {
    if (!env.app) {
      env.ctx = createContext(testConfig(overrides));
      if (opts.mail) {
        env.mail = new MemoryMailer();
        env.ctx.mailer = env.mail;
      }
      env.app = await buildApp(env.ctx, { logger: false });
    }
    env.mail?.sent.splice(0);
    await env.ctx.db.execute(sql`
      TRUNCATE users, workspaces, sessions, files, instance_settings RESTART IDENTITY CASCADE`);
    await env.ctx.redis.flushdb();
  });
  afterAll(async () => {
    await env.app?.close();
    await env.ctx?.close();
  });
  return env;
}

export interface TestUser {
  id: string;
  email: string;
  accessToken: string;
  cookie: string;
  workspaceId: string;
}

export function refreshCookieFrom(res: { cookies: { name: string; value: string }[] }) {
  const c = res.cookies.find((x) => x.name === 'novio_refresh');
  return c?.value ? `novio_refresh=${c.value}` : '';
}

export async function registerUser(
  { app }: TestEnv,
  opts: { email?: string; name?: string; inviteToken?: string } = {},
): Promise<TestUser> {
  const email = opts.email ?? `user-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: {
      email,
      name: opts.name ?? 'Test',
      password: TEST_PASSWORD,
      inviteToken: opts.inviteToken,
    },
  });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  const body = res.json<AuthTokensResponse>();
  const ws = await app.inject({
    method: 'GET',
    url: '/api/workspaces',
    headers: { authorization: `Bearer ${body.accessToken}` },
  });
  return {
    id: body.user.id,
    email,
    accessToken: body.accessToken,
    cookie: refreshCookieFrom(res),
    workspaceId: ws.json<{ id: string }[]>()[0]!.id,
  };
}

export const bearer = (u: { accessToken: string }) => ({
  authorization: `Bearer ${u.accessToken}`,
});

/** Admin registers first, then invites `email` into their workspace and registers that user. */
export async function inviteAndRegister(
  env: TestEnv,
  admin: TestUser,
  role = 'member',
  email?: string,
) {
  const target = email ?? `member-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const inv = await env.app.inject({
    method: 'POST',
    url: `/api/workspaces/${admin.workspaceId}/invites`,
    headers: bearer(admin),
    payload: { email: target, role },
  });
  const token = inv.json<{ url: string }>().url.split('/invite/')[1]!;
  return registerUser(env, { email: target, inviteToken: token });
}
