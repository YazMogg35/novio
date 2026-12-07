import { describe, expect, it } from 'vitest';
import type { JournalEntry, JournalList, Page, PageSummary, User } from '@novio/shared';
import { bearer, inviteAndRegister, registerUser, setupTestApp, type TestUser } from './helpers';

const env = setupTestApp();

async function call<T>(user: TestUser, method: string, url: string, payload?: unknown) {
  const res = await env.app.inject({
    method: method as 'GET',
    url,
    headers: bearer(user),
    payload: payload as object,
  });
  return { status: res.statusCode, body: (res.body ? res.json<T>() : undefined) as T };
}

describe('journal', () => {
  it('creates one private entry per day in the user’s Journal folder', async () => {
    const user = await registerUser(env);
    const ws = user.workspaceId;
    const first = await call<JournalEntry>(
      user,
      'PUT',
      `/api/workspaces/${ws}/journal/2026-12-02`,
      {
        title: 'Mercredi 2 décembre 2026',
      },
    );
    expect(first.status).toBe(201);
    const again = await call<JournalEntry>(
      user,
      'PUT',
      `/api/workspaces/${ws}/journal/2026-12-02`,
      {
        title: 'Autre titre',
      },
    );
    expect(again.status).toBe(200);
    expect(again.body.pageId).toBe(first.body.pageId);
    await call(user, 'PUT', `/api/workspaces/${ws}/journal/2026-12-04`, { title: 'Vendredi' });

    const list = (
      await call<JournalList>(
        user,
        'GET',
        `/api/workspaces/${ws}/journal?from=2026-11-30&to=2026-12-06`,
      )
    ).body;
    expect(list.entries.map((e) => e.date).sort()).toEqual(['2026-12-02', '2026-12-04']);
    const page = (await call<Page>(user, 'GET', `/api/pages/${first.body.pageId}`)).body;
    expect(page).toMatchObject({
      title: 'Mercredi 2 décembre 2026',
      visibility: 'private',
      parentId: list.folderId,
    });
    const tree = (await call<PageSummary[]>(user, 'GET', `/api/workspaces/${ws}/pages`)).body;
    expect(tree.find((p) => p.id === list.folderId)).toMatchObject({
      kind: 'folder',
      title: 'Journal',
    });

    // Other members have their own journal and do not see this one.
    const bob = await inviteAndRegister(env, user);
    const bobList = (
      await call<JournalList>(
        bob,
        'GET',
        `/api/workspaces/${ws}/journal?from=2026-11-30&to=2026-12-06`,
      )
    ).body;
    expect(bobList).toEqual({ entries: [], folderId: null });
    expect((await call(bob, 'GET', `/api/pages/${first.body.pageId}`)).status).toBe(404);

    // A deleted entry can be recreated; a copy is not a journal entry.
    const copy = (await call<Page>(user, 'POST', `/api/pages/${first.body.pageId}/duplicate`)).body;
    await call(user, 'DELETE', `/api/pages/${first.body.pageId}`);
    const recreated = await call<JournalEntry>(
      user,
      'PUT',
      `/api/workspaces/${ws}/journal/2026-12-02`,
      {
        title: 'Mercredi',
      },
    );
    expect(recreated.status).toBe(201);
    expect(recreated.body.pageId).not.toBe(copy.id);
  });

  it('copies the chosen template and validates dates', async () => {
    const user = await registerUser(env);
    const ws = user.workspaceId;
    const tpl = (
      await call<Page>(user, 'POST', `/api/workspaces/${ws}/pages`, {
        title: 'Modèle journal',
        markdown: '## Gratitude\n\n## Objectifs',
      })
    ).body;
    await call(user, 'PATCH', `/api/pages/${tpl.id}`, { isTemplate: true });
    const entry = await call<JournalEntry>(
      user,
      'PUT',
      `/api/workspaces/${ws}/journal/2026-01-15`,
      {
        title: 'Jeudi 15 janvier',
        templateId: tpl.id,
      },
    );
    expect(entry.status).toBe(201);
    const search = await call<{ id: string }[] | { results: { id: string }[] }>(
      user,
      'GET',
      `/api/workspaces/${ws}/search?q=Gratitude`,
    );
    const results = Array.isArray(search.body) ? search.body : search.body.results;
    expect(results.some((r) => r.id === entry.body.pageId)).toBe(true);

    const notTemplate = await call(user, 'PUT', `/api/workspaces/${ws}/journal/2026-01-16`, {
      title: 'x',
      templateId: entry.body.pageId,
    });
    expect(notTemplate.status).toBe(400);
    expect(
      (await call(user, 'PUT', `/api/workspaces/${ws}/journal/2026-13-45`, { title: 'x' })).status,
    ).toBe(400);
  });

  it('stores personal preferences', async () => {
    const user = await registerUser(env);
    await call(user, 'PATCH', '/api/me', { preferences: { editor: { font: 'serif' } } });
    const me = await call<User>(user, 'PATCH', '/api/me', {
      preferences: { journalTemplates: { [user.workspaceId]: null } },
    });
    expect(me.body.preferences).toEqual({
      editor: { font: 'serif' },
      journalTemplates: { [user.workspaceId]: null },
    });
  });

  it('archives and restores a workspace', async () => {
    const user = await registerUser(env);
    const url = `/api/workspaces/${user.workspaceId}`;
    const archived = await call<{ archivedAt: string | null }>(user, 'PATCH', url, {
      archived: true,
    });
    expect(archived.body.archivedAt).not.toBeNull();
    const list = (
      await call<{ id: string; archivedAt: string | null }[]>(user, 'GET', '/api/workspaces')
    ).body;
    expect(list.find((w) => w.id === user.workspaceId)!.archivedAt).not.toBeNull();
    const member = await inviteAndRegister(env, user);
    expect((await call(member, 'PATCH', url, { archived: false })).status).toBe(403);
    expect(
      (await call<{ archivedAt: string | null }>(user, 'PATCH', url, { archived: false })).body
        .archivedAt,
    ).toBeNull();
  });
});
