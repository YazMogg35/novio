import { describe, expect, it } from 'vitest';
import type {
  NotificationsResponse,
  Page,
  PagePermission,
  PageSummary,
  SearchResult,
  ShareResult,
} from '@novio/shared';
import { bearer, inviteAndRegister, registerUser, setupTestApp, type TestUser } from './helpers';

const env = setupTestApp({}, { mail: true });

async function createPage(
  user: TestUser,
  body: Record<string, unknown>,
  workspaceId = user.workspaceId,
) {
  const res = await env.app.inject({
    method: 'POST',
    url: `/api/workspaces/${workspaceId}/pages`,
    headers: bearer(user),
    payload: body,
  });
  if (res.statusCode !== 201) throw new Error(`${res.statusCode} ${res.body}`);
  return res.json<Page>();
}
const get = (user: TestUser, id: string) =>
  env.app.inject({ method: 'GET', url: `/api/pages/${id}`, headers: bearer(user) });
const share = (user: TestUser, id: string, email: string, role = 'read') =>
  env.app.inject({
    method: 'POST',
    url: `/api/pages/${id}/permissions`,
    headers: bearer(user),
    payload: { email, role },
  });
const list = async (user: TestUser, workspaceId: string) =>
  (
    await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${workspaceId}/pages`,
      headers: bearer(user),
    })
  ).json<PageSummary[]>();

describe('sharing a page with a person', () => {
  it('lets a guest see and edit only what was shared (with sub-pages)', async () => {
    const alice = await registerUser(env, { name: 'Alice' });
    const projet = await createPage(alice, { title: 'Projet client', visibility: 'workspace' });
    const annexe = await createPage(alice, { title: 'Annexe', parentId: projet.id });
    await createPage(alice, { title: 'Interne', visibility: 'workspace' });
    const guest = await inviteAndRegister(env, alice, 'guest');

    expect((await get(guest, projet.id)).statusCode).toBe(404);
    const res = await share(alice, projet.id, guest.email, 'read');
    expect(res.json<ShareResult>()).toMatchObject({ status: 'granted', emailSent: true });
    expect(env.mail.sent.at(-1)!.subject).toBe('Alice a partagé « Projet client » avec vous');

    expect((await list(guest, alice.workspaceId)).map((p) => p.title).sort()).toEqual([
      'Annexe',
      'Projet client',
    ]);
    expect((await get(guest, annexe.id)).json<Page>().access).toBe('read');
    const denied = await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${annexe.id}`,
      headers: bearer(guest),
      payload: { title: 'x' },
    });
    expect(denied.statusCode).toBe(403);

    // Upgrade to edit: the guest can now edit and create sub-pages (but not root pages).
    await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${projet.id}/permissions/${guest.id}`,
      headers: bearer(alice),
      payload: { role: 'edit' },
    });
    const ok = await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${annexe.id}`,
      headers: bearer(guest),
      payload: { title: 'Annexe A' },
    });
    expect(ok.statusCode).toBe(200);
    await expect(
      createPage(guest, { title: 'Sous-page', parentId: projet.id }, alice.workspaceId),
    ).resolves.toBeDefined();
    await expect(createPage(guest, { title: 'Racine' }, alice.workspaceId)).rejects.toThrow(/403/);

    // Guests cannot re-share; the permission list shows inheritance.
    expect((await share(guest, projet.id, 'x@example.com')).statusCode).toBe(403);
    const perms = await env.app.inject({
      method: 'GET',
      url: `/api/pages/${annexe.id}/permissions`,
      headers: bearer(alice),
    });
    expect(perms.json<PagePermission[]>()).toEqual([
      expect.objectContaining({ userId: guest.id, role: 'edit', inherited: true }),
    ]);

    // Search follows the same rules.
    const found = await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${alice.workspaceId}/search?q=interne`,
      headers: bearer(guest),
    });
    expect(found.json<SearchResult[]>()).toEqual([]);

    await env.app.inject({
      method: 'DELETE',
      url: `/api/pages/${projet.id}/permissions/${guest.id}`,
      headers: bearer(alice),
    });
    expect((await get(guest, annexe.id)).statusCode).toBe(404);
  });

  it('shares a private page with another member, shown as "shared with me"', async () => {
    const alice = await registerUser(env);
    const bob = await inviteAndRegister(env, alice);
    const journal = await createPage(alice, { title: 'Journal privé' });
    expect((await get(bob, journal.id)).statusCode).toBe(404);
    await share(alice, journal.id, bob.email, 'read');
    const page = (await get(bob, journal.id)).json<Page>();
    expect(page).toMatchObject({ access: 'read', visibility: 'private', ownerId: alice.id });

    const notifs = await env.app.inject({
      method: 'GET',
      url: `/api/notifications?workspaceId=${alice.workspaceId}`,
      headers: bearer(bob),
    });
    expect(notifs.json<NotificationsResponse>()).toMatchObject({
      unread: 1,
      items: [
        { type: 'share', page: { title: 'Journal privé' }, actor: { id: alice.id }, read: false },
      ],
    });
    await env.app.inject({
      method: 'POST',
      url: '/api/notifications/read',
      headers: bearer(bob),
      payload: { workspaceId: alice.workspaceId },
    });
    const after = await env.app.inject({
      method: 'GET',
      url: `/api/notifications?workspaceId=${alice.workspaceId}`,
      headers: bearer(bob),
    });
    expect(after.json<NotificationsResponse>().unread).toBe(0);
  });

  it('invites people without an account and grants the page on sign-up', async () => {
    const alice = await registerUser(env);
    const page = await createPage(alice, { title: 'Devis' });
    const res = (await share(alice, page.id, 'client@example.com', 'edit')).json<ShareResult>();
    expect(res.status).toBe('invited');
    const token = res.inviteUrl!.split('/invite/')[1]!;
    const client = await registerUser(env, { email: 'client@example.com', inviteToken: token });
    const workspaces = (
      await env.app.inject({ method: 'GET', url: '/api/workspaces', headers: bearer(client) })
    ).json<{ id: string; role: string }[]>();
    expect(workspaces).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: alice.workspaceId, role: 'guest' })]),
    );
    expect((await get(client, page.id)).json<Page>().access).toBe('edit');
  });
});

describe('templates', () => {
  it('instantiates a template with its sub-pages as normal pages', async () => {
    const user = await registerUser(env);
    const tpl = await createPage(user, { title: 'Compte rendu de réunion', icon: '📝' });
    await createPage(user, { title: 'Actions', parentId: tpl.id });
    const marked = await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${tpl.id}`,
      headers: bearer(user),
      payload: { isTemplate: true },
    });
    expect(marked.json<Page>().isTemplate).toBe(true);

    const res = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${tpl.id}/instantiate`,
      headers: bearer(user),
      payload: { visibility: 'workspace' },
    });
    expect(res.statusCode).toBe(201);
    const page = res.json<Page>();
    expect(page).toMatchObject({
      title: 'Compte rendu de réunion',
      icon: '📝',
      isTemplate: false,
      visibility: 'workspace',
      parentId: null,
    });
    const children = (await list(user, user.workspaceId)).filter((p) => p.parentId === page.id);
    expect(children.map((c) => [c.title, c.visibility, c.isTemplate])).toEqual([
      ['Actions', 'workspace', false],
    ]);

    const notTemplate = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/instantiate`,
      headers: bearer(user),
      payload: {},
    });
    expect(notTemplate.json().error.code).toBe('NOT_A_TEMPLATE');
  });
});

describe('locking', () => {
  it('blocks changes on a locked page until it is unlocked', async () => {
    const user = await registerUser(env);
    const page = await createPage(user, { title: 'Procédure' });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${page.id}`,
      headers: bearer(user),
      payload: { locked: true },
    });
    const blocked = await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${page.id}`,
      headers: bearer(user),
      payload: { title: 'Autre' },
    });
    expect(blocked.statusCode).toBe(423);
    expect(blocked.json().error.code).toBe('PAGE_LOCKED');
    const unlock = await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${page.id}`,
      headers: bearer(user),
      payload: { locked: false, title: 'Autre' },
    });
    expect(unlock.json<Page>()).toMatchObject({ locked: false, title: 'Autre' });
  });
});
