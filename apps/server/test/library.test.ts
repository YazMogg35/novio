import { describe, expect, it } from 'vitest';
import type { LibraryRow, Page } from '@novio/shared';
import { bearer, inviteAndRegister, registerUser, setupTestApp, type TestUser } from './helpers';

const env = setupTestApp();

const create = async (user: TestUser, body: Record<string, unknown>) =>
  (
    await env.app.inject({
      method: 'POST',
      url: `/api/workspaces/${user.workspaceId}/pages`,
      headers: bearer(user),
      payload: body,
    })
  ).json<Page>();
const library = async (user: TestUser, workspaceId: string, query: string) => {
  const res = await env.app.inject({
    method: 'GET',
    url: `/api/workspaces/${workspaceId}/library?${query}`,
    headers: bearer(user),
  });
  expect(res.statusCode).toBe(200);
  return res.json<LibraryRow[]>();
};
const titles = (rows: LibraryRow[]) => rows.map((r) => r.title);

describe('library', () => {
  it('lists the tabs with location, author, sub-pages and last visit', async () => {
    const alice = await registerUser(env, { name: 'Alice' });
    const ws = alice.workspaceId;
    const team = await create(alice, { title: 'Wiki', visibility: 'workspace' });
    const child = await create(alice, { title: 'Procédures', parentId: team.id });
    const priv = await create(alice, { title: 'Brouillon', visibility: 'private' });

    expect(titles(await library(alice, ws, 'view=team'))).toEqual(['Wiki']);
    const privateRows = await library(alice, ws, 'view=private');
    expect(titles(privateRows)).toEqual(['Brouillon']);
    expect(privateRows[0]).toMatchObject({
      createdBy: { name: 'Alice' },
      location: { type: 'private' },
      childCount: 0,
    });
    const wiki = (await library(alice, ws, 'view=team'))[0]!;
    expect(wiki).toMatchObject({ childCount: 1, location: { type: 'workspace' } });
    const children = await library(alice, ws, `view=children&parentId=${team.id}`);
    expect(children).toEqual([
      expect.objectContaining({
        id: child.id,
        location: expect.objectContaining({ type: 'page', pageId: team.id, title: 'Wiki' }),
      }),
    ]);

    // Recent: pages opened, most recent first, with the time of the visit.
    for (const id of [priv.id, child.id]) {
      const res = await env.app.inject({
        method: 'POST',
        url: `/api/pages/${id}/visit`,
        headers: bearer(alice),
      });
      expect(res.statusCode).toBe(204);
    }
    const recent = await library(alice, ws, 'view=recent');
    expect(titles(recent)).toEqual(['Procédures', 'Brouillon']);
    expect(recent[0]!.visitedAt).not.toBeNull();

    await env.app.inject({
      method: 'PUT',
      url: `/api/pages/${priv.id}/favorite`,
      headers: bearer(alice),
    });
    expect(titles(await library(alice, ws, 'view=favorites'))).toEqual(['Brouillon']);

    // Shared with a person: listed in "shared" for both, private pages stay private.
    const bob = await inviteAndRegister(env, alice);
    await env.app.inject({
      method: 'POST',
      url: `/api/pages/${priv.id}/permissions`,
      headers: bearer(alice),
      payload: { email: bob.email, role: 'read' },
    });
    expect(titles(await library(alice, ws, 'view=shared'))).toEqual(['Brouillon']);
    expect(titles(await library(bob, ws, 'view=shared'))).toEqual(['Brouillon']);
    // Published through a public link: listed too, with how each page is shared.
    const link = await env.app.inject({
      method: 'PUT',
      url: `/api/pages/${team.id}/public-link`,
      headers: bearer(alice),
      payload: {},
    });
    expect(link.statusCode).toBe(200);
    const shared = await library(alice, ws, 'view=shared');
    expect(titles(shared)).toEqual(['Brouillon', 'Wiki']);
    expect(shared.find((r) => r.title === 'Wiki')!.sharing).toEqual({
      publicLink: true,
      people: [],
    });
    expect(shared.find((r) => r.title === 'Brouillon')!.sharing).toEqual({
      publicLink: false,
      people: [{ id: bob.id, name: expect.any(String) }],
    });
    expect((await library(alice, ws, 'view=team'))[0]!.sharing).toBeNull();
    expect(titles(await library(bob, ws, 'view=private'))).toEqual([]);
    expect(titles(await library(bob, ws, 'view=team'))).toEqual(['Wiki']);
    // Bob's visits are his own.
    expect(await library(bob, ws, 'view=recent')).toEqual([]);
  });
});
