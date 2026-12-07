import { describe, expect, it } from 'vitest';
import type { Database, DbRow, Page, PageSummary, PublicPage } from '@novio/shared';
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

async function createDatabase(user: TestUser, title = 'Tâches') {
  const res = await call<Page>(user, 'POST', `/api/workspaces/${user.workspaceId}/pages`, {
    title,
    kind: 'database',
    visibility: 'workspace',
  });
  expect(res.status).toBe(201);
  return res.body;
}

describe('databases', () => {
  it('creates a database with default properties and a table view', async () => {
    const user = await registerUser(env);
    const db = await createDatabase(user);
    expect(db.kind).toBe('database');
    const schema = (await call<Database>(user, 'GET', `/api/databases/${db.id}`)).body;
    expect(schema.properties.map((p) => p.type)).toEqual(['select', 'date']);
    expect(schema.views).toHaveLength(1);
    expect(schema.views[0]!.type).toBe('table');
  });

  it('adds rows with validated values and merges updates', async () => {
    const user = await registerUser(env);
    const db = await createDatabase(user);
    const a = await call<DbRow>(user, 'POST', `/api/databases/${db.id}/rows`, {
      title: 'Écrire',
      values: { status: 'todo', date: '2026-03-10' },
    });
    expect(a.status).toBe(201);
    const b = await call<DbRow>(user, 'POST', `/api/databases/${db.id}/rows`, { title: 'Relire' });
    expect(b.body.position > a.body.position).toBe(true);

    const bad = await call<{ error: { code: string } }>(
      user,
      'POST',
      `/api/databases/${db.id}/rows`,
      {
        values: { status: 'inconnu' },
      },
    );
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_VALUES');

    const updated = await call<DbRow>(user, 'PATCH', `/api/pages/${a.body.id}/values`, {
      values: { status: 'done', date: null },
    });
    expect(updated.body.values).toEqual({ status: 'done' });

    const rows = (await call<DbRow[]>(user, 'GET', `/api/databases/${db.id}/rows`)).body;
    expect(rows.map((r) => r.title)).toEqual(['Écrire', 'Relire']);

    // Rows are pages: a page created inside the database is a row, documents cannot be moved in.
    const viaPages = await call<Page>(user, 'POST', `/api/workspaces/${user.workspaceId}/pages`, {
      parentId: db.id,
      title: 'Via pages',
    });
    expect(viaPages.body.kind).toBe('db_row');
    const doc = await call<Page>(user, 'POST', `/api/workspaces/${user.workspaceId}/pages`, {
      title: 'Doc',
    });
    const move = await call(user, 'POST', `/api/pages/${doc.body.id}/move`, { parentId: db.id });
    expect(move.status).toBe(400);
    const out = await call(user, 'POST', `/api/pages/${a.body.id}/move`, { parentId: null });
    expect(out.status).toBe(400);
    // Reordering inside the database is allowed.
    const reorder = await call(user, 'POST', `/api/pages/${b.body.id}/move`, {
      parentId: db.id,
      afterId: null,
    });
    expect(reorder.status).toBe(200);
    const order = (await call<DbRow[]>(user, 'GET', `/api/databases/${db.id}/rows`)).body;
    expect(order[0]!.title).toBe('Relire');
  });

  it('updates the schema, refuses duplicates and protects locked databases', async () => {
    const user = await registerUser(env);
    const db = await createDatabase(user);
    const schema = (await call<Database>(user, 'GET', `/api/databases/${db.id}`)).body;
    const res = await call<Database>(user, 'PATCH', `/api/databases/${db.id}`, {
      properties: [...schema.properties, { id: 'pts', name: 'Points', type: 'number' }],
      views: [
        ...schema.views,
        {
          id: 'board',
          name: 'Kanban',
          type: 'board',
          groupBy: 'status',
          filters: [],
          sorts: [],
          hiddenProperties: [],
        },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.views.map((v) => v.type)).toEqual(['table', 'board']);
    const dup = await call(user, 'PATCH', `/api/databases/${db.id}`, {
      properties: [
        { id: 'x', name: 'A', type: 'text' },
        { id: 'x', name: 'B', type: 'text' },
      ],
    });
    expect(dup.status).toBe(400);
    const reserved = await call(user, 'PATCH', `/api/databases/${db.id}`, {
      properties: [{ id: 'title', name: 'A', type: 'text' }],
    });
    expect(reserved.status).toBe(400);

    await call(user, 'PATCH', `/api/pages/${db.id}`, { locked: true });
    const locked = await call(user, 'PATCH', `/api/databases/${db.id}`, { views: schema.views });
    expect(locked.status).toBe(423);
  });

  it('applies page access: readers cannot edit, other people do not see private databases', async () => {
    const alice = await registerUser(env);
    const db = await createDatabase(alice);
    const row = (
      await call<DbRow>(alice, 'POST', `/api/databases/${db.id}/rows`, { title: 'Ligne' })
    ).body;
    // A guest with read access through an explicit share.
    const bob = await inviteAndRegister(env, alice, 'guest');
    expect(
      (
        await call(alice, 'POST', `/api/pages/${db.id}/permissions`, {
          email: bob.email,
          role: 'read',
        })
      ).status,
    ).toBeLessThan(300);
    expect((await call<DbRow[]>(bob, 'GET', `/api/databases/${db.id}/rows`)).body).toHaveLength(1);
    expect((await call(bob, 'POST', `/api/databases/${db.id}/rows`, {})).status).toBe(403);
    expect(
      (await call(bob, 'PATCH', `/api/pages/${row.id}/values`, { values: { status: 'done' } }))
        .status,
    ).toBe(403);

    const priv = (
      await call<Page>(alice, 'POST', `/api/workspaces/${alice.workspaceId}/pages`, {
        title: 'Perso',
        kind: 'database',
      })
    ).body;
    const carol = await inviteAndRegister(env, alice);
    expect((await call(carol, 'GET', `/api/databases/${priv.id}`)).status).toBe(404);
  });

  it('duplicates a database with its schema and rows', async () => {
    const user = await registerUser(env);
    const db = await createDatabase(user, 'Lectures');
    await call(user, 'POST', `/api/databases/${db.id}/rows`, {
      title: 'Livre',
      values: { status: 'doing' },
    });
    const copy = (await call<Page>(user, 'POST', `/api/pages/${db.id}/duplicate`)).body;
    expect(copy.kind).toBe('database');
    expect((await call<Database>(user, 'GET', `/api/databases/${copy.id}`)).status).toBe(200);
    const rows = (await call<DbRow[]>(user, 'GET', `/api/databases/${copy.id}/rows`)).body;
    expect(rows.map((r) => [r.title, r.values.status])).toEqual([['Livre', 'doing']]);
    const tree = (
      await call<PageSummary[]>(user, 'GET', `/api/workspaces/${user.workspaceId}/pages`)
    ).body;
    expect(tree.filter((p) => p.kind === 'db_row')).toHaveLength(2);
  });

  it('restores a row whose database was deleted as an ordinary page', async () => {
    const user = await registerUser(env);
    const db = await createDatabase(user);
    const row = (
      await call<DbRow>(user, 'POST', `/api/databases/${db.id}/rows`, { title: 'Orpheline' })
    ).body;
    await call(user, 'DELETE', `/api/pages/${row.id}`);
    await call(user, 'DELETE', `/api/pages/${db.id}`);
    const restored = await call<Page>(user, 'POST', `/api/pages/${row.id}/restore`);
    expect(restored.body.parentId).toBeNull();
    expect(restored.body.kind).toBe('page');
  });
});

describe('published databases', () => {
  it('shows shared rows and values, never people', async () => {
    const user = await registerUser(env);
    const db = await createDatabase(user, 'Catalogue');
    const schema = (await call<Database>(user, 'GET', `/api/databases/${db.id}`)).body;
    await call(user, 'PATCH', `/api/databases/${db.id}`, {
      properties: [...schema.properties, { id: 'owner', name: 'Responsable', type: 'person' }],
    });
    const row = (
      await call<DbRow>(user, 'POST', `/api/databases/${db.id}/rows`, {
        title: 'Produit',
        values: { status: 'done', owner: user.id },
      })
    ).body;
    const link = await call<{ url: string }>(user, 'PUT', `/api/pages/${db.id}/public-link`, {
      includeSubpages: true,
    });
    expect(link.status).toBe(200);
    const token = link.body.url.split('/s/')[1]!;
    const pub = await env.app.inject({ method: 'GET', url: `/api/public/${token}` });
    const body = pub.json<PublicPage>();
    expect(body.children).toEqual([]);
    expect(body.database!.properties.map((p) => p.id)).toEqual(['status', 'date']);
    expect(body.database!.rows.map((r) => [r.title, r.values])).toEqual([
      ['Produit', { status: 'done' }],
    ]);
    const rowPage = (
      await env.app.inject({ method: 'GET', url: `/api/public/${token}?pageId=${row.id}` })
    ).json<PublicPage>();
    expect(rowPage.row!.values).toEqual({ status: 'done' });
  });
});
