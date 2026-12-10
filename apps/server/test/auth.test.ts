import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sessions } from '@novio/db';
import type { AuthTokensResponse, MfaRequiredResponse } from '@novio/shared';
import { generateTotp } from '../src/lib/totp';
import {
  bearer,
  inviteAndRegister,
  refreshCookieFrom,
  registerUser,
  setupTestApp,
  TEST_PASSWORD,
} from './helpers';

const env = setupTestApp();

const login = (email: string, password = TEST_PASSWORD, device?: object) =>
  env.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password, device } });

describe('registration', () => {
  it('makes the first user admin with a personal workspace, then requires an invite', async () => {
    const config = await env.app.inject({ method: 'GET', url: '/api/auth/config' });
    expect(config.json()).toMatchObject({ needsSetup: true, registrationMode: 'invite' });

    const admin = await registerUser(env, { email: 'admin@example.com', name: 'Alice' });
    const me = await env.app.inject({ method: 'GET', url: '/api/me', headers: bearer(admin) });
    expect(me.json()).toMatchObject({
      email: 'admin@example.com',
      instanceRole: 'admin',
      totpEnabled: false,
    });
    const ws = await env.app.inject({
      method: 'GET',
      url: '/api/workspaces',
      headers: bearer(admin),
    });
    expect(ws.json()).toEqual([
      expect.objectContaining({ name: 'Espace de Alice', role: 'owner' }),
    ]);

    const closed = await env.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'bob@example.com', name: 'Bob', password: TEST_PASSWORD },
    });
    expect(closed.statusCode).toBe(403);
    expect(closed.json().error.code).toBe('REGISTRATION_CLOSED');

    const bob = await inviteAndRegister(env, admin, 'member', 'bob@example.com');
    const bobMe = await env.app.inject({ method: 'GET', url: '/api/me', headers: bearer(bob) });
    expect(bobMe.json().instanceRole).toBe('member');
    const bobWs = await env.app.inject({
      method: 'GET',
      url: '/api/workspaces',
      headers: bearer(bob),
    });
    expect(bobWs.json()).toHaveLength(2);
  });

  it('allows open registration when the admin enables it', async () => {
    const admin = await registerUser(env);
    await env.app.inject({
      method: 'PATCH',
      url: '/api/admin/settings',
      headers: bearer(admin),
      payload: { registrationMode: 'open' },
    });
    await expect(registerUser(env, { email: 'open@example.com' })).resolves.toBeDefined();
  });

  it('validates input with Zod', async () => {
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'not-an-email', name: '', password: 'short' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });
});

describe('login and sessions', () => {
  it('rejects bad credentials and locks the account after repeated failures', async () => {
    const user = await registerUser(env);
    for (let i = 0; i < 5; i++)
      expect((await login(user.email, 'wrong-password')).statusCode).toBe(401);
    const locked = await login(user.email);
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error.code).toBe('ACCOUNT_LOCKED');
  });

  it('gives web clients a cookie and native clients a refresh token in the body', async () => {
    const user = await registerUser(env);
    const web = await login(user.email);
    expect(web.json().refreshToken).toBeUndefined();
    const cookie = web.cookies.find((c) => c.name === 'novio_refresh');
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/api/auth' });

    const mobile = await login(user.email, TEST_PASSWORD, { name: 'iPhone', type: 'ios' });
    expect(mobile.json().refreshToken).toMatch(/\./);
    expect(mobile.cookies.find((c) => c.name === 'novio_refresh')).toBeUndefined();
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const user = await registerUser(env);
    const first = await env.app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: user.cookie },
    });
    expect(first.statusCode).toBe(200);
    const rotated = refreshCookieFrom(first);
    expect(rotated).not.toBe(user.cookie);

    // Within the grace period the previous token still works (parallel tabs).
    const parallel = await env.app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: user.cookie },
    });
    expect(parallel.statusCode).toBe(200);

    // Afterwards, replaying it revokes the session.
    await env.ctx.db.update(sessions).set({ refreshRotatedAt: new Date(Date.now() - 60_000) });
    const replay = await env.app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: user.cookie },
    });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe('TOKEN_REUSE');
    const after = await env.app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: rotated },
    });
    expect(after.statusCode).toBe(401);
    const me = await env.app.inject({ method: 'GET', url: '/api/me', headers: bearer(user) });
    expect(me.statusCode).toBe(401);
  });

  it('refreshes native sessions from the body', async () => {
    const user = await registerUser(env);
    const mobile = (
      await login(user.email, TEST_PASSWORD, { name: 'Pixel', type: 'android' })
    ).json<AuthTokensResponse>();
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      payload: { refreshToken: mobile.refreshToken },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().refreshToken).toBeDefined();
    expect(res.json().refreshToken).not.toBe(mobile.refreshToken);
  });

  it('lists sessions per device and revokes them immediately', async () => {
    const user = await registerUser(env);
    const phone = (
      await login(user.email, TEST_PASSWORD, { name: 'iPhone', type: 'ios' })
    ).json<AuthTokensResponse>();
    const list = await env.app.inject({
      method: 'GET',
      url: '/api/me/sessions',
      headers: bearer(user),
    });
    expect(list.json()).toHaveLength(2);
    const phoneSession = list
      .json<{ id: string; deviceName: string; current: boolean }[]>()
      .find((s) => s.deviceName === 'iPhone')!;
    expect(phoneSession.current).toBe(false);

    const del = await env.app.inject({
      method: 'DELETE',
      url: `/api/me/sessions/${phoneSession.id}`,
      headers: bearer(user),
    });
    expect(del.statusCode).toBe(204);
    const denied = await env.app.inject({ method: 'GET', url: '/api/me', headers: bearer(phone) });
    expect(denied.statusCode).toBe(401);
    const refresh = await env.app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      payload: { refreshToken: phone.refreshToken },
    });
    expect(refresh.statusCode).toBe(401);
  });

  it('logout revokes the current session', async () => {
    const user = await registerUser(env);
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: user.cookie },
    });
    expect(res.statusCode).toBe(204);
    const me = await env.app.inject({ method: 'GET', url: '/api/me', headers: bearer(user) });
    expect(me.statusCode).toBe(401);
    const [row] = await env.ctx.db.select().from(sessions).where(eq(sessions.userId, user.id));
    expect(row!.revokedAt).not.toBeNull();
  });

  it('disabled users can no longer log in', async () => {
    const admin = await registerUser(env);
    const bob = await inviteAndRegister(env, admin);
    const res = await env.app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${bob.id}`,
      headers: bearer(admin),
      payload: { disabled: true },
    });
    expect(res.statusCode).toBe(200);
    expect((await login(bob.email)).statusCode).toBe(403);
    expect(
      (await env.app.inject({ method: 'GET', url: '/api/me', headers: bearer(bob) })).statusCode,
    ).toBe(401);
    // Members cannot reach admin routes; the last admin cannot demote themselves.
    const self = await env.app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${admin.id}`,
      headers: bearer(admin),
      payload: { instanceRole: 'member' },
    });
    expect(self.statusCode).toBe(400);
  });
});

describe('TOTP two-factor authentication', () => {
  it('enables 2FA, requires the code at login and accepts single-use recovery codes', async () => {
    const user = await registerUser(env);
    // The password is asked again: a session alone cannot add a way to sign in.
    const unconfirmed = await env.app.inject({
      method: 'POST',
      url: '/api/me/totp/setup',
      headers: bearer(user),
      payload: { password: 'pas-le-bon' },
    });
    expect(unconfirmed.statusCode).toBe(400);
    expect(unconfirmed.json().error.code).toBe('INVALID_PASSWORD');
    const setup = await env.app.inject({
      method: 'POST',
      url: '/api/me/totp/setup',
      headers: bearer(user),
      payload: { password: TEST_PASSWORD },
    });
    const { secret, otpauthUrl } = setup.json<{ secret: string; otpauthUrl: string }>();
    expect(otpauthUrl).toContain('otpauth://totp/Novio');

    const bad = await env.app.inject({
      method: 'POST',
      url: '/api/me/totp/enable',
      headers: bearer(user),
      payload: { code: '000000' },
    });
    expect(bad.statusCode).toBe(400);
    const enable = await env.app.inject({
      method: 'POST',
      url: '/api/me/totp/enable',
      headers: bearer(user),
      payload: { code: generateTotp(secret) },
    });
    const { recoveryCodes } = enable.json<{ recoveryCodes: string[] }>();
    expect(recoveryCodes).toHaveLength(10);

    const step1 = (await login(user.email)).json<MfaRequiredResponse>();
    expect(step1.mfaRequired).toBe(true);
    const step2 = await env.app.inject({
      method: 'POST',
      url: '/api/auth/login/totp',
      payload: { mfaToken: step1.mfaToken, code: generateTotp(secret) },
    });
    expect(step2.statusCode).toBe(200);
    expect(step2.json().user.totpEnabled).toBe(true);

    // The same TOTP code cannot be replayed.
    const replay = await env.app.inject({
      method: 'POST',
      url: '/api/auth/login/totp',
      payload: { mfaToken: step1.mfaToken, code: generateTotp(secret) },
    });
    expect(replay.statusCode).toBe(401);

    const recovery = recoveryCodes[0]!;
    const withRecovery = await env.app.inject({
      method: 'POST',
      url: '/api/auth/login/totp',
      payload: { mfaToken: step1.mfaToken, code: recovery.toUpperCase() },
    });
    expect(withRecovery.statusCode).toBe(200);
    const again = await env.app.inject({
      method: 'POST',
      url: '/api/auth/login/totp',
      payload: { mfaToken: step1.mfaToken, code: recovery },
    });
    expect(again.statusCode).toBe(401);

    // Remaining codes, then a new set: the previous codes stop working.
    const status = await env.app.inject({
      method: 'GET',
      url: '/api/me/totp/recovery-codes',
      headers: bearer(user),
    });
    expect(status.json()).toEqual({ remaining: 9 });
    const refused = await env.app.inject({
      method: 'POST',
      url: '/api/me/totp/recovery-codes',
      headers: bearer(user),
      payload: { code: '000000' },
    });
    expect(refused.statusCode).toBe(400);
    const fresh = await env.app.inject({
      method: 'POST',
      url: '/api/me/totp/recovery-codes',
      headers: bearer(user),
      payload: { code: recoveryCodes[1]! },
    });
    const next = fresh.json<{ recoveryCodes: string[] }>().recoveryCodes;
    expect(next).toHaveLength(10);
    const old = await env.app.inject({
      method: 'POST',
      url: '/api/auth/login/totp',
      payload: { mfaToken: step1.mfaToken, code: recoveryCodes[2]! },
    });
    expect(old.statusCode).toBe(401);
    const renewed = await env.app.inject({
      method: 'POST',
      url: '/api/auth/login/totp',
      payload: { mfaToken: step1.mfaToken, code: next[0]! },
    });
    expect(renewed.statusCode).toBe(200);
  });
});

describe('security headers and docs', () => {
  it('serves health, OpenAPI and hardening headers', async () => {
    const health = await env.app.inject({ method: 'GET', url: '/api/health' });
    expect(health.json()).toMatchObject({ status: 'ok' });
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    const spec = await env.app.inject({ method: 'GET', url: '/api/docs/json' });
    expect(spec.statusCode).toBe(200);
    expect(Object.keys(spec.json().paths)).toContain('/api/auth/login');
    // The administration page only links to the documentation when the server serves it.
    const admin = await registerUser(env);
    const settings = await env.app.inject({
      method: 'GET',
      url: '/api/admin/settings',
      headers: bearer(admin),
    });
    expect(settings.json()).toMatchObject({ registrationMode: 'invite', apiDocs: true });
  });

  it('only allows the public origin for CORS', async () => {
    const ok = await env.app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'http://novio.test' },
    });
    expect(ok.headers['access-control-allow-origin']).toBe('http://novio.test');
    const ko = await env.app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'https://evil.example' },
    });
    expect(ko.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('OIDC routes are disabled by default', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/auth/oidc/start' });
    expect(res.statusCode).toBe(404);
  });
});
