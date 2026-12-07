import { describe, expect, it } from 'vitest';
import type { Collection, DbRow, Page, PageProperties, PageSummary } from '@novio/shared';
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

describe('workspace page properties and tags', () => {
  it('has a Tags property, stores values on pages and validates them', async () => {
    const user = await registerUser(env);
    const ws = user.workspaceId;
    const url = `/api/workspaces/${ws}/page-properties`;
    const initial = (await call<PageProperties>(user, 'GET', url)).body;
    expect(initial.properties).toEqual([
      { id: 'tags', name: 'Tags', type: 'multi_select', options: [] },
    ]);

    const saved = await call<PageProperties>(user, 'PUT', url, {
      properties: [
        { ...initial.properties[0]!, options: [{ id: 'perso', name: 'Perso', color: 'blue' }] },
        { id: 'due', name: 'Échéance', type: 'date' },
      ],
    });
    expect(saved.status).toBe(200);
    expect(
      (await call(user, 'PUT', url, { properties: [{ id: 'due', name: 'x', type: 'date' }] }))
        .status,
    ).toBe(400);
    expect(
      (
        await call(user, 'PUT', url, {
          properties: [{ id: 'tags', name: 'Tags', type: 'select', options: [] }],
        })
      ).status,
    ).toBe(400);

    const page = (
      await call<Page>(user, 'POST', `/api/workspaces/${ws}/pages`, { title: 'Courses' })
    ).body;
    const set = await call<DbRow>(user, 'PATCH', `/api/pages/${page.id}/values`, {
      values: { tags: ['perso'], due: '2026-12-24' },
    });
    expect(set.body.values).toEqual({ tags: ['perso'], due: '2026-12-24' });
    expect(
      (await call(user, 'PATCH', `/api/pages/${page.id}/values`, { values: { tags: ['inconnu'] } }))
        .status,
    ).toBe(400);
    const list = (await call<PageSummary[]>(user, 'GET', `/api/workspaces/${ws}/pages`)).body;
    expect(list.find((p) => p.id === page.id)!.values).toEqual({
      tags: ['perso'],
      due: '2026-12-24',
    });
    expect((await call<Page>(user, 'GET', `/api/pages/${page.id}`)).body.values.tags).toEqual([
      'perso',
    ]);

    // Guests cannot change the workspace schema.
    const guest = await inviteAndRegister(env, user, 'guest');
    expect((await call(guest, 'PUT', url, saved.body)).status).toBe(403);
    expect((await call(guest, 'GET', `/api/workspaces/${ws}/collections`)).status).toBe(403);
  });

  it('manages collections (saved views)', async () => {
    const user = await registerUser(env);
    const ws = user.workspaceId;
    const view = {
      id: 'v1',
      name: 'Perso',
      type: 'table',
      filters: [{ propertyId: 'tags', op: 'contains', value: 'perso' }],
      sorts: [],
      hiddenProperties: [],
    };
    const created = await call<Collection>(user, 'POST', `/api/workspaces/${ws}/collections`, {
      name: 'Perso',
      view,
    });
    expect(created.status).toBe(201);
    const renamed = await call<Collection>(user, 'PATCH', `/api/collections/${created.body.id}`, {
      name: 'Maison',
    });
    expect(renamed.body).toMatchObject({ name: 'Maison', view: { filters: view.filters } });
    expect(
      (await call<Collection[]>(user, 'GET', `/api/workspaces/${ws}/collections`)).body,
    ).toHaveLength(1);
    const other = await inviteAndRegister(env, user, 'guest');
    expect(
      (await call(other, 'PATCH', `/api/collections/${created.body.id}`, { name: 'x' })).status,
    ).toBe(404);
    expect((await call(user, 'DELETE', `/api/collections/${created.body.id}`)).status).toBe(204);
    expect(
      (await call<Collection[]>(user, 'GET', `/api/workspaces/${ws}/collections`)).body,
    ).toEqual([]);
  });
});
