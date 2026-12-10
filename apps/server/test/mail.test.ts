import { describe, expect, it } from 'vitest';
import { bearer, registerUser, setupTestApp, TEST_PASSWORD } from './helpers';

const env = setupTestApp({}, { mail: true });

const tokenFrom = (text: string) => /token=([\w-]+)/.exec(text)?.[1];

describe('e-mail features', () => {
  it('advertises mail support in the auth config', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/auth/config' });
    expect(res.json().mail).toBe(true);
  });

  it('keeps a single reset link valid at a time', async () => {
    await registerUser(env, { email: 'zoe@example.com', name: 'Zoé' });
    const ask = () =>
      env.app.inject({
        method: 'POST',
        url: '/api/auth/password/forgot',
        payload: { email: 'zoe@example.com' },
      });
    await ask();
    const first = tokenFrom(env.mail.sent.at(-1)!.text)!;
    await ask();
    const second = tokenFrom(env.mail.sent.at(-1)!.text)!;
    const reset = (token: string) =>
      env.app.inject({
        method: 'POST',
        url: '/api/auth/password/reset',
        payload: { token, password: 'nouveau-mot-de-passe-42' },
      });
    expect((await reset(first)).statusCode).toBe(400);
    expect((await reset(second)).statusCode).toBe(204);
  });

  it('resets a forgotten password and logs out every device', async () => {
    const user = await registerUser(env, { email: 'zoe@example.com', name: 'Zoé' });
    const forgot = await env.app.inject({
      method: 'POST',
      url: '/api/auth/password/forgot',
      payload: { email: 'ZOE@example.com' },
    });
    expect(forgot.statusCode).toBe(204);
    const mail = env.mail.sent.at(-1)!;
    expect(mail.to).toBe('zoe@example.com');
    expect(mail.subject).toContain('Réinitialisation');
    expect(mail.html).toContain('Bonjour Zoé');
    const token = tokenFrom(mail.text)!;

    const reset = await env.app.inject({
      method: 'POST',
      url: '/api/auth/password/reset',
      payload: { token, password: 'nouveau-mot-de-passe-42' },
    });
    expect(reset.statusCode).toBe(204);
    expect(env.mail.sent.at(-1)!.subject).toContain('Alerte de sécurité');

    // Old sessions are revoked, the token is single-use, the new password works.
    expect(
      (await env.app.inject({ method: 'GET', url: '/api/me', headers: bearer(user) })).statusCode,
    ).toBe(401);
    const again = await env.app.inject({
      method: 'POST',
      url: '/api/auth/password/reset',
      payload: { token, password: 'encore-un-autre-42' },
    });
    expect(again.statusCode).toBe(400);
    const oldLogin = await env.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'zoe@example.com', password: TEST_PASSWORD },
    });
    expect(oldLogin.statusCode).toBe(401);
    const login = await env.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'zoe@example.com', password: 'nouveau-mot-de-passe-42' },
    });
    expect(login.statusCode).toBe(200);
  });

  it('does not reveal unknown addresses', async () => {
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/auth/password/forgot',
      payload: { email: 'nobody@example.com' },
    });
    expect(res.statusCode).toBe(204);
    expect(env.mail.sent).toHaveLength(0);
  });

  it('e-mails invitations and security alerts', async () => {
    const admin = await registerUser(env, { name: 'Alice' });
    const inv = await env.app.inject({
      method: 'POST',
      url: `/api/workspaces/${admin.workspaceId}/invites`,
      headers: bearer(admin),
      payload: { email: 'bob@example.com' },
    });
    expect(inv.json().emailSent).toBe(true);
    const mail = env.mail.sent.at(-1)!;
    expect(mail).toMatchObject({
      to: 'bob@example.com',
      subject: 'Alice vous invite dans « Espace de Alice »',
    });
    expect(mail.text).toContain(inv.json().url);

    await env.app.inject({
      method: 'POST',
      url: '/api/me/password',
      headers: bearer(admin),
      payload: { currentPassword: TEST_PASSWORD, newPassword: 'un-autre-mot-de-passe' },
    });
    expect(env.mail.sent.at(-1)!.text).toContain('mot de passe de votre compte a été modifié');
  });
});

describe('without SMTP', () => {
  const plain = setupTestApp();
  it('password reset is unavailable', async () => {
    const res = await plain.app.inject({
      method: 'POST',
      url: '/api/auth/password/forgot',
      payload: { email: 'a@example.com' },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('MAIL_DISABLED');
  });
});
