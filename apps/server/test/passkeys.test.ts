import { describe, expect, it } from 'vitest';
import type { AuthTokensResponse, Passkey, PasskeyLoginOptions } from '@novio/shared';
import { bearer, registerUser, setupTestApp, type TestUser, TEST_PASSWORD } from './helpers';
import { SoftAuthenticator } from './soft-authenticator';

const env = setupTestApp({}, { mail: true });

async function enroll(user: TestUser, authenticator: SoftAuthenticator, name = 'MacBook') {
  const opts = await env.app.inject({
    method: 'POST',
    url: '/api/me/passkeys/registration/options',
    headers: bearer(user),
    payload: { password: TEST_PASSWORD },
  });
  expect(opts.statusCode).toBe(200);
  expect(opts.json()).toMatchObject({ rp: { id: 'novio.test', name: 'Novio' } });
  return env.app.inject({
    method: 'POST',
    url: '/api/me/passkeys/registration/verify',
    headers: bearer(user),
    payload: { response: authenticator.register(opts.json()), name },
  });
}

async function passkeyLogin(authenticator: SoftAuthenticator, device?: object) {
  const opts = (
    await env.app.inject({ method: 'POST', url: '/api/auth/passkey/options' })
  ).json<PasskeyLoginOptions>();
  return env.app.inject({
    method: 'POST',
    url: '/api/auth/passkey/verify',
    payload: {
      challengeId: opts.challengeId,
      response: authenticator.authenticate(opts.options),
      device,
    },
  });
}

describe('passkeys', () => {
  it('requires the key to check who holds it (PIN, fingerprint, face)', async () => {
    const user = await registerUser(env);
    // A bare security key, touched without PIN: not enough for what replaces password and 2FA.
    const bare = new SoftAuthenticator('novio.test', 'http://novio.test');
    bare.userVerified = false;
    expect((await enroll(user, bare)).statusCode).toBe(400);

    const key = new SoftAuthenticator('novio.test', 'http://novio.test');
    expect((await enroll(user, key)).statusCode).toBe(201);
    key.userVerified = false;
    expect((await passkeyLogin(key)).statusCode).toBe(401);
    key.userVerified = true;
    expect((await passkeyLogin(key)).statusCode).toBe(200);
  });

  it('registers a passkey, logs in without password and notifies by e-mail', async () => {
    const user = await registerUser(env);
    const authenticator = new SoftAuthenticator('novio.test', 'http://novio.test');
    const res = await enroll(user, authenticator);
    expect(res.statusCode).toBe(201);
    expect(res.json<Passkey>()).toMatchObject({ name: 'MacBook', lastUsedAt: null });
    expect(env.mail.sent.at(-1)?.text).toContain('MacBook');

    const login = await passkeyLogin(authenticator, { name: 'iPhone', type: 'ios' });
    expect(login.statusCode).toBe(200);
    const body = login.json<AuthTokensResponse>();
    expect(body.user.id).toBe(user.id);
    expect(body.refreshToken).toBeDefined();

    const list = await env.app.inject({
      method: 'GET',
      url: '/api/me/passkeys',
      headers: bearer(user),
    });
    expect(list.json<Passkey[]>()[0]!.lastUsedAt).not.toBeNull();
  });

  it('rejects replayed challenges, unknown credentials and wrong origins', async () => {
    const user = await registerUser(env);
    const authenticator = new SoftAuthenticator('novio.test', 'http://novio.test');
    await enroll(user, authenticator);

    const opts = (
      await env.app.inject({ method: 'POST', url: '/api/auth/passkey/options' })
    ).json<PasskeyLoginOptions>();
    const response = authenticator.authenticate(opts.options);
    const first = await env.app.inject({
      method: 'POST',
      url: '/api/auth/passkey/verify',
      payload: { challengeId: opts.challengeId, response },
    });
    expect(first.statusCode).toBe(200);
    const replay = await env.app.inject({
      method: 'POST',
      url: '/api/auth/passkey/verify',
      payload: { challengeId: opts.challengeId, response },
    });
    expect(replay.statusCode).toBe(401);

    expect(
      (await passkeyLogin(new SoftAuthenticator('novio.test', 'http://novio.test'))).statusCode,
    ).toBe(401);

    const phishing = new SoftAuthenticator('novio.test', 'https://evil.example');
    const bad = await enroll(user, phishing, 'Phishing');
    expect(bad.statusCode).toBe(400);
  });

  it('renames and deletes passkeys; a deleted passkey can no longer log in', async () => {
    const user = await registerUser(env);
    const authenticator = new SoftAuthenticator('novio.test', 'http://novio.test');
    const { id } = (await enroll(user, authenticator)).json<Passkey>();
    const renamed = await env.app.inject({
      method: 'PATCH',
      url: `/api/me/passkeys/${id}`,
      headers: bearer(user),
      payload: { name: 'YubiKey' },
    });
    expect(renamed.json().name).toBe('YubiKey');
    const del = await env.app.inject({
      method: 'DELETE',
      url: `/api/me/passkeys/${id}`,
      headers: bearer(user),
    });
    expect(del.statusCode).toBe(204);
    expect((await passkeyLogin(authenticator)).statusCode).toBe(401);
  });

  it('refuses passkey login for disabled accounts', async () => {
    const admin = await registerUser(env);
    await env.app.inject({
      method: 'PATCH',
      url: '/api/admin/settings',
      headers: bearer(admin),
      payload: { registrationMode: 'open' },
    });
    const bob = await registerUser(env);
    const authenticator = new SoftAuthenticator('novio.test', 'http://novio.test');
    await enroll(bob, authenticator);
    await env.app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${bob.id}`,
      headers: bearer(admin),
      payload: { disabled: true },
    });
    expect((await passkeyLogin(authenticator)).statusCode).toBe(403);
  });
});
