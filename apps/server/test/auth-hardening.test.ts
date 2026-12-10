// Sessions, sign-in and input handling tightened after the security review of December 2026.
import { describe, expect, it } from 'vitest';
import type { AuthTokensResponse, FileInfo, Member, Page, Workspace } from '@novio/shared';
import { eq } from 'drizzle-orm';
import { oauthClients, sessions, workspaceInvites } from '@novio/db';
import { generateTotp } from '../src/lib/totp';
import { purgeStaleAccess } from '../src/modules/maintenance';
import {
  bearer,
  inviteAndRegister,
  registerUser,
  setupTestApp,
  TEST_PASSWORD,
  type TestUser,
} from './helpers';

const env = setupTestApp();

const post = (url: string, payload: object, user?: TestUser) =>
  env.app.inject({ method: 'POST', url, payload, ...(user ? { headers: bearer(user) } : {}) });
const nativeLogin = async (email: string) =>
  (
    await post('/api/auth/login', {
      email,
      password: TEST_PASSWORD,
      device: { name: 'Pixel', type: 'android' },
    })
  ).json<AuthTokensResponse>();
const refresh = (refreshToken: string) => post('/api/auth/refresh', { refreshToken });

describe('sessions', () => {
  it('revokes the session when a refresh token several rotations old comes back', async () => {
    const user = await registerUser(env);
    const first = (await nativeLogin(user.email)).refreshToken!;
    // Someone holding a copy of the token refreshes twice (the owner's app was closed).
    const second = (await refresh(first)).json<AuthTokensResponse>().refreshToken!;
    const third = (await refresh(second)).json<AuthTokensResponse>();
    expect(third.refreshToken).toBeTruthy();

    // The owner comes back with the first token: theft is assumed, the session ends for both.
    const owner = await refresh(first);
    expect(owner.statusCode).toBe(401);
    expect(owner.json().error.code).toBe('TOKEN_REUSE');
    const thief = await refresh(third.refreshToken!);
    expect(thief.statusCode).toBe(401);
    expect(thief.json().error.code).toBe('SESSION_REVOKED');
    const me = await env.app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${third.accessToken}` },
    });
    expect(me.statusCode).toBe(401);
  });

  it('answers 401 (not 500) to a malformed refresh token, and keeps app tokens out of OAuth', async () => {
    const malformed = await refresh(
      '------------------------------------.aaaaaaaaaaaaaaaaaaaaaaaa',
    );
    expect(malformed.statusCode).toBe(401);

    const user = await registerUser(env);
    const token = (await nativeLogin(user.email)).refreshToken!;
    const oauth = await env.app.inject({
      method: 'POST',
      url: '/api/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: token,
      }).toString(),
    });
    expect(oauth.json()).toMatchObject({ error: 'invalid_grant' });
    // Refused untouched: the app's own token still works (it was rotated away before).
    const again = await refresh(token);
    expect(again.statusCode).toBe(200);
    expect(again.json<AuthTokensResponse>().refreshToken).toBeTruthy();
  });

  it('evaluates no more guesses than the limit, even sent at the same time', async () => {
    const user = await registerUser(env);
    const guesses = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        post('/api/auth/login', { email: user.email, password: `mauvais-mot-de-passe-${i}` }),
      ),
    );
    const evaluated = guesses.filter((r) => r.json().error.code === 'INVALID_CREDENTIALS');
    const locked = guesses.filter((r) => r.json().error.code === 'ACCOUNT_LOCKED');
    expect(evaluated.length).toBeLessThanOrEqual(5);
    expect(evaluated.length + locked.length).toBe(30);
    // The right password is refused too while the account is locked.
    const right = await post('/api/auth/login', { email: user.email, password: TEST_PASSWORD });
    expect(right.statusCode).toBe(429);
  });
});

describe('two-factor reset by an administrator', () => {
  it('lets a locked-out person sign in again, never for one’s own account', async () => {
    const admin = await registerUser(env);
    const bob = await inviteAndRegister(env, admin, 'member');
    const { secret } = (await post('/api/me/totp/setup', { password: TEST_PASSWORD }, bob)).json<{
      secret: string;
    }>();
    await post('/api/me/totp/enable', { code: generateTotp(secret) }, bob);
    const signIn = () => post('/api/auth/login', { email: bob.email, password: TEST_PASSWORD });
    expect((await signIn()).json()).toMatchObject({ mfaRequired: true });

    const reset = (user: TestUser, id: string) =>
      post(`/api/admin/users/${id}/reset-2fa`, {}, user);
    expect((await reset(bob, bob.id)).statusCode).toBe(403);
    expect((await reset(admin, admin.id)).statusCode).toBe(400);
    const done = await reset(admin, bob.id);
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ id: bob.id, totpEnabled: false });
    // Password only from now on; nothing left to reset.
    expect((await signIn()).json<AuthTokensResponse>().accessToken).toBeTruthy();
    expect((await reset(admin, bob.id)).statusCode).toBe(400);
  });
});

describe('input the database cannot store', () => {
  it('is a request error, not a server error', async () => {
    const user = await registerUser(env);
    const patch = (url: string, payload: object) =>
      env.app.inject({ method: 'PATCH', url, payload, headers: bearer(user) });
    const get = (url: string) => env.app.inject({ method: 'GET', url, headers: bearer(user) });

    expect((await patch('/api/me', { name: 'a\u0000b' })).statusCode).toBe(400);
    const ws = `/api/workspaces/${user.workspaceId}`;
    expect((await get(`${ws}/journal?from=0000-00-00&to=9999-99-99`)).statusCode).toBe(400);
    const day = await env.app.inject({
      method: 'PUT',
      url: `${ws}/journal/2026-02-31`,
      headers: bearer(user),
    });
    expect(day.statusCode).toBe(400);
    // Nothing to change: answered with the current state.
    const same = await patch(ws, {});
    expect(same.statusCode).toBe(200);
    expect(same.json<Workspace>().id).toBe(user.workspaceId);
    expect((await patch(`/api/admin/users/${user.id}`, {})).statusCode).toBe(200);
  });
});

describe('workspaces', () => {
  it('shows guests the names of the team, not its addresses', async () => {
    const alice = await registerUser(env);
    const bob = await inviteAndRegister(env, alice, 'member');
    const carol = await inviteAndRegister(env, alice, 'guest');
    const list = (user: TestUser) =>
      env.app
        .inject({
          method: 'GET',
          url: `/api/workspaces/${alice.workspaceId}/members`,
          headers: bearer(user),
        })
        .then((res) => res.json<Member[]>());
    const seenByGuest = await list(carol);
    expect(seenByGuest.map((m) => m.email).sort()).toEqual(['', '', carol.email]);
    expect(seenByGuest.every((m) => m.name)).toBe(true);
    expect((await list(bob)).map((m) => m.email)).toContain(alice.email);

    // Tasks of a workspace: members of it only.
    await env.app.inject({
      method: 'PATCH',
      url: '/api/admin/settings',
      headers: bearer(alice),
      payload: { registrationMode: 'open' },
    });
    const stranger = await registerUser(env);
    const jobs = await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${alice.workspaceId}/jobs`,
      headers: bearer(stranger),
    });
    expect(jobs.statusCode).toBe(404);
  });

  it('raises the role of a guest who accepts an invitation as a member', async () => {
    const alice = await registerUser(env);
    const carol = await inviteAndRegister(env, alice, 'guest');
    const invite = await post(
      `/api/workspaces/${alice.workspaceId}/invites`,
      { email: carol.email, role: 'member' },
      alice,
    );
    const token = invite.json<{ url: string }>().url.split('/invite/')[1]!;
    const accepted = await post(`/api/invites/${token}/accept`, {}, carol);
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json<Workspace>().role).toBe('member');
  });
});

describe('invitations on an instance where accounts are created by invitation', () => {
  it('lets only its administrators invite people without an account', async () => {
    const admin = await registerUser(env);
    const bob = await inviteAndRegister(env, admin, 'member');
    const carol = await inviteAndRegister(env, admin, 'guest');
    const page = (
      await post(
        `/api/workspaces/${admin.workspaceId}/pages`,
        { title: 'Projet', visibility: 'workspace' },
        bob,
      )
    ).json<Page>();
    const share = (user: TestUser, email: string) =>
      post(`/api/pages/${page.id}/permissions`, { email, role: 'read' }, user);

    // A member: people who have an account, not new ones — by a share or from a workspace.
    expect((await share(bob, carol.email)).json()).toMatchObject({ status: 'granted' });
    const refused = await share(bob, 'nouveau@example.com');
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe('INVITE_ADMIN_ONLY');
    const ownWorkspaces = (
      await env.app.inject({ method: 'GET', url: '/api/workspaces', headers: bearer(bob) })
    ).json<Workspace[]>();
    const personal = ownWorkspaces.find((w) => w.role === 'owner')!;
    const invite = (user: TestUser, workspaceId: string, email: string) =>
      post(`/api/workspaces/${workspaceId}/invites`, { email, role: 'member' }, user);
    expect((await invite(bob, personal.id, 'nouveau@example.com')).statusCode).toBe(403);
    expect((await invite(bob, personal.id, carol.email)).statusCode).toBe(201);

    // Public links need no account: open to everyone who can edit the page.
    const link = await env.app.inject({
      method: 'PUT',
      url: `/api/pages/${page.id}/public-link`,
      headers: bearer(bob),
      payload: {},
    });
    expect(link.statusCode).toBe(200);

    // The administrator invites whoever they want.
    expect((await share(admin, 'nouveau@example.com')).json()).toMatchObject({ status: 'invited' });
    expect((await invite(admin, admin.workspaceId, 'autre@example.com')).statusCode).toBe(201);

    // Open registration: anyone could sign up anyway.
    await env.app.inject({
      method: 'PATCH',
      url: '/api/admin/settings',
      headers: bearer(admin),
      payload: { registrationMode: 'open' },
    });
    expect((await share(bob, 'encore@example.com')).json()).toMatchObject({ status: 'invited' });
  });
});

describe('daily clean-up of what no longer gives access', () => {
  it('removes old sessions and invitations, and applications that never connected', async () => {
    const admin = await registerUser(env);
    const old = new Date(Date.now() - 40 * 86_400_000);
    // An old revoked session next to the live one; an invitation long expired; two applications.
    const login = await post('/api/auth/login', {
      email: admin.email,
      password: TEST_PASSWORD,
      device: { name: 'Vieux', type: 'android' },
    });
    const oldSessionId = JSON.parse(
      Buffer.from(
        login.json<AuthTokensResponse>().accessToken.split('.')[1]!,
        'base64url',
      ).toString(),
    ).sid as string;
    await env.ctx.db.update(sessions).set({ revokedAt: old }).where(eq(sessions.id, oldSessionId));
    await post(
      `/api/workspaces/${admin.workspaceId}/invites`,
      { email: 'ancien@example.com', role: 'member' },
      admin,
    );
    await env.ctx.db.update(workspaceInvites).set({ expiresAt: old });
    const register = async () =>
      (
        await post('/api/oauth/register', {
          client_name: 'Assistant',
          redirect_uris: ['https://app.example.com/callback'],
        })
      ).json<{ client_id: string }>().client_id;
    const unused = await register();
    const used = await register();
    await env.ctx.db.update(oauthClients).set({ createdAt: old });
    await env.ctx.db
      .update(oauthClients)
      .set({ lastUsedAt: new Date() })
      .where(eq(oauthClients.id, used));

    expect(await purgeStaleAccess(env.ctx)).toMatchObject({ sessions: 1, invites: 1 });
    const left = (await env.ctx.db.select().from(oauthClients)).map((c) => c.id);
    expect(left).toContain(used);
    expect(left).not.toContain(unused);
    expect(await env.ctx.db.$count(sessions, eq(sessions.id, oldSessionId))).toBe(0);
    // The session in use is untouched.
    const me = await env.app.inject({ method: 'GET', url: '/api/me', headers: bearer(admin) });
    expect(me.statusCode).toBe(200);
  });
});

describe('uploaded files', () => {
  it('are never served as a script or a style sheet of the application', async () => {
    const user = await registerUser(env);
    const page = (
      await post(`/api/workspaces/${user.workspaceId}/pages`, { title: 'Notes' }, user)
    ).json<Page>();
    const boundary = '----novio-test';
    const upload = await env.app.inject({
      method: 'POST',
      url: `/api/workspaces/${user.workspaceId}/files`,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, ...bearer(user) },
      payload: Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="pageId"\r\n\r\n${page.id}\r\n` +
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.js"\r\nContent-Type: text/javascript\r\n\r\n` +
          `document.title = 'x'\r\n--${boundary}--\r\n`,
      ),
    });
    const file = upload.json<FileInfo>();
    const served = await env.app.inject({ method: 'GET', url: file.url });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toBe('application/octet-stream');
    expect(served.headers['content-disposition']).toMatch(/^attachment/);
  });
});
