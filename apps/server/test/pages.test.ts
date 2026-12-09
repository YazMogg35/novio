import { describe, expect, it } from 'vitest';
import { buildTree, type Page, type PageSummary } from '@novio/shared';
import { bearer, inviteAndRegister, registerUser, setupTestApp, type TestUser } from './helpers';

const env = setupTestApp();

async function createPage(
  user: TestUser,
  body: Record<string, unknown> = {},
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

const list = async (user: TestUser, workspaceId = user.workspaceId) =>
  (
    await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${workspaceId}/pages`,
      headers: bearer(user),
    })
  ).json<PageSummary[]>();

const titles = (pages: { title: string }[]) => pages.map((p) => p.title);

describe('page tree', () => {
  it('creates nested pages with breadcrumb and inherited visibility', async () => {
    const user = await registerUser(env);
    const root = await createPage(user, { title: 'Projets', icon: '📁', visibility: 'workspace' });
    const child = await createPage(user, { title: 'Novio', parentId: root.id });
    const grandchild = await createPage(user, { title: 'Specs', parentId: child.id });
    expect(child.visibility).toBe('workspace');
    expect(grandchild.breadcrumb.map((b) => b.title)).toEqual(['Projets', 'Novio']);

    const tree = buildTree(await list(user));
    expect(tree[0]?.title).toBe('Projets');
    expect(tree[0]?.children[0]?.children[0]?.title).toBe('Specs');
  });

  it('orders siblings and moves pages before/after/into others', async () => {
    const user = await registerUser(env);
    const a = await createPage(user, { title: 'A' });
    const b = await createPage(user, { title: 'B' });
    const c = await createPage(user, { title: 'C' });
    expect(titles(await list(user))).toEqual(['A', 'B', 'C']);

    await env.app.inject({
      method: 'POST',
      url: `/api/pages/${c.id}/move`,
      headers: bearer(user),
      payload: { parentId: null, afterId: null },
    });
    expect(titles(await list(user))).toEqual(['C', 'A', 'B']);
    await env.app.inject({
      method: 'POST',
      url: `/api/pages/${c.id}/move`,
      headers: bearer(user),
      payload: { parentId: null, afterId: a.id },
    });
    expect(titles(await list(user))).toEqual(['A', 'C', 'B']);

    const into = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${a.id}/move`,
      headers: bearer(user),
      payload: { parentId: b.id },
    });
    expect(into.json<Page>().parentId).toBe(b.id);

    // A page cannot be moved inside its own subtree.
    const cycle = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${b.id}/move`,
      headers: bearer(user),
      payload: { parentId: a.id },
    });
    expect(cycle.statusCode).toBe(400);
    expect(cycle.json().error.code).toBe('INVALID_MOVE');
  });

  it('creates a page with initial Markdown content (shared text)', async () => {
    const user = await registerUser(env);
    const page = await createPage(user, {
      title: 'Partagé depuis le téléphone',
      markdown: 'Lien : https://example.com\n\n- un\n- deux',
    });
    const { pageContents } = await import('@novio/db');
    const { eq } = await import('drizzle-orm');
    const [row] = await env.ctx.db
      .select()
      .from(pageContents)
      .where(eq(pageContents.pageId, page.id));
    expect(row!.contentText).toBe('Lien : https://example.com\nun\ndeux');
    expect(row!.ydoc).not.toBeNull();
  });

  it('updates title, icon and width', async () => {
    const user = await registerUser(env);
    const page = await createPage(user);
    const res = await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${page.id}`,
      headers: bearer(user),
      payload: { title: 'Réunion du lundi', icon: '🗓️', fullWidth: true },
    });
    expect(res.json()).toMatchObject({ title: 'Réunion du lundi', icon: '🗓️', fullWidth: true });
    // The former switch and the three widths stay consistent.
    expect(res.json()).toMatchObject({ width: 'full' });
    const patch = (payload: object) =>
      env.app.inject({
        method: 'PATCH',
        url: `/api/pages/${page.id}`,
        headers: bearer(user),
        payload,
      });
    expect((await patch({ width: 'wide' })).json()).toMatchObject({
      width: 'wide',
      fullWidth: false,
    });
    expect((await patch({ width: null })).json()).toMatchObject({ width: null, fullWidth: false });
  });

  it('lists the children of a folder alphabetically once asked (not in a database)', async () => {
    const user = await registerUser(env);
    const folder = await createPage(user, { kind: 'folder', title: 'Classeur' });
    for (const title of ['Zèbre', 'âne', 'Chapitre 10', 'Chapitre 2'])
      await createPage(user, { parentId: folder.id, title });
    const patch = (id: string, childrenOrder: string) =>
      env.app.inject({
        method: 'PATCH',
        url: `/api/pages/${id}`,
        headers: bearer(user),
        payload: { childrenOrder },
      });
    expect(folder.childrenOrder).toBe('manual');
    expect((await patch(folder.id, 'title')).json()).toMatchObject({ childrenOrder: 'title' });
    const tree = buildTree(await list(user));
    const node = tree.find((n) => n.id === folder.id)!;
    expect(titles(node.children)).toEqual(['âne', 'Chapitre 2', 'Chapitre 10', 'Zèbre']);

    const database = await createPage(user, { kind: 'database', title: 'Base' });
    expect((await patch(database.id, 'title')).statusCode).toBe(400);
  });

  it('duplicates a page with its children', async () => {
    const user = await registerUser(env);
    const root = await createPage(user, { title: 'Modèle' });
    await createPage(user, { title: 'Enfant', parentId: root.id });
    const after = await createPage(user, { title: 'Suivante' });
    const dup = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${root.id}/duplicate`,
      headers: bearer(user),
    });
    expect(dup.statusCode).toBe(201);
    const pages = await list(user);
    const rootTitles = buildTree(pages).map((n) => n.title);
    expect(rootTitles).toEqual(['Modèle', 'Modèle (copie)', 'Suivante']);
    const copy = buildTree(pages)[1]!;
    expect(copy.children.map((c) => c.title)).toEqual(['Enfant']);
    expect(after.id).toBeDefined();
  });
});

describe('visibility and permissions', () => {
  it('hides private pages from other members and workspace pages from guests', async () => {
    const admin = await registerUser(env);
    const shared = await createPage(admin, { title: 'Partagée', visibility: 'workspace' });
    const secret = await createPage(admin, { title: 'Secrète' });
    const bob = await inviteAndRegister(env, admin, 'member');
    const guest = await inviteAndRegister(env, admin, 'guest');

    expect(titles(await list(bob, admin.workspaceId))).toEqual(['Partagée']);
    const peek = await env.app.inject({
      method: 'GET',
      url: `/api/pages/${secret.id}`,
      headers: bearer(bob),
    });
    expect(peek.statusCode).toBe(404);

    const edit = await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${shared.id}`,
      headers: bearer(bob),
      payload: { title: 'Modifiée' },
    });
    expect(edit.statusCode).toBe(200);

    const guestEdit = await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${shared.id}`,
      headers: bearer(guest),
      payload: { title: 'Non' },
    });
    // Guests only see pages explicitly shared with them (see sharing.test.ts).
    expect(guestEdit.statusCode).toBe(404);
    const guestRead = await env.app.inject({
      method: 'GET',
      url: `/api/pages/${shared.id}`,
      headers: bearer(guest),
    });
    expect(guestRead.statusCode).toBe(404);

    // Non-members cannot see the workspace at all.
    const outsider = await inviteAndRegister(env, admin, 'member');
    await env.app.inject({
      method: 'DELETE',
      url: `/api/workspaces/${admin.workspaceId}/members/${outsider.id}`,
      headers: bearer(admin),
    });
    const denied = await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${admin.workspaceId}/pages`,
      headers: bearer(outsider),
    });
    expect(denied.statusCode).toBe(404);
  });

  it('moving a shared subtree to Private hides it from others', async () => {
    const admin = await registerUser(env);
    const root = await createPage(admin, { title: 'Équipe', visibility: 'workspace' });
    await createPage(admin, { title: 'Notes', parentId: root.id });
    const bob = await inviteAndRegister(env, admin);
    expect(await list(bob, admin.workspaceId)).toHaveLength(2);
    await env.app.inject({
      method: 'POST',
      url: `/api/pages/${root.id}/move`,
      headers: bearer(admin),
      payload: { parentId: null, visibility: 'private' },
    });
    expect(await list(bob, admin.workspaceId)).toHaveLength(0);
  });
});

describe('trash and favorites', () => {
  it('soft-deletes a subtree, restores it and deletes permanently', async () => {
    const user = await registerUser(env);
    const parent = await createPage(user, { title: 'Parent' });
    await createPage(user, { title: 'Enfant', parentId: parent.id });

    expect(
      (
        await env.app.inject({
          method: 'DELETE',
          url: `/api/pages/${parent.id}`,
          headers: bearer(user),
        })
      ).statusCode,
    ).toBe(204);
    expect(await list(user)).toHaveLength(0);
    const trash = await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${user.workspaceId}/trash`,
      headers: bearer(user),
    });
    expect(titles(trash.json())).toEqual(['Parent']);

    const restored = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${parent.id}/restore`,
      headers: bearer(user),
    });
    expect(restored.statusCode).toBe(200);
    expect(titles(await list(user)).sort()).toEqual(['Enfant', 'Parent']);

    await env.app.inject({
      method: 'DELETE',
      url: `/api/pages/${parent.id}`,
      headers: bearer(user),
    });
    const destroy = await env.app.inject({
      method: 'DELETE',
      url: `/api/pages/${parent.id}/permanent`,
      headers: bearer(user),
    });
    expect(destroy.statusCode).toBe(204);
    const empty = await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${user.workspaceId}/trash`,
      headers: bearer(user),
    });
    expect(empty.json()).toEqual([]);
  });

  it('restores a child to the root when its parent is still in the trash', async () => {
    const user = await registerUser(env);
    const parent = await createPage(user, { title: 'Parent' });
    const child = await createPage(user, { title: 'Enfant', parentId: parent.id });
    await env.app.inject({
      method: 'DELETE',
      url: `/api/pages/${child.id}`,
      headers: bearer(user),
    });
    await env.app.inject({
      method: 'DELETE',
      url: `/api/pages/${parent.id}`,
      headers: bearer(user),
    });
    const restored = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${child.id}/restore`,
      headers: bearer(user),
    });
    expect(restored.json<Page>().parentId).toBeNull();
  });

  it('manages favorites', async () => {
    const user = await registerUser(env);
    const page = await createPage(user, { title: 'Favori' });
    await env.app.inject({
      method: 'PUT',
      url: `/api/pages/${page.id}/favorite`,
      headers: bearer(user),
    });
    const favs = await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${user.workspaceId}/favorites`,
      headers: bearer(user),
    });
    expect(titles(favs.json())).toEqual(['Favori']);
    const detail = await env.app.inject({
      method: 'GET',
      url: `/api/pages/${page.id}`,
      headers: bearer(user),
    });
    expect(detail.json().isFavorite).toBe(true);
    await env.app.inject({
      method: 'DELETE',
      url: `/api/pages/${page.id}/favorite`,
      headers: bearer(user),
    });
    const none = await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${user.workspaceId}/favorites`,
      headers: bearer(user),
    });
    expect(none.json()).toEqual([]);
  });
});
