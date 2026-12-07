import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { files, pageContents, pageLinks, pages } from '@novio/db';
import {
  PAGE_FRAGMENT,
  type Backlink,
  type FileInfo,
  type Page,
  type Workspace,
} from '@novio/shared';
import { purgeOrphanFiles, purgeTrash, reindexPages } from '../src/modules/maintenance';
import { bearer, inviteAndRegister, registerUser, setupTestApp, type TestUser } from './helpers';

const env = setupTestApp();
let baseUrl: string | null = null;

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
  return res.json<Page>();
}

async function upload(user: TestUser, workspaceId = user.workspaceId): Promise<FileInfo> {
  const boundary = '----t';
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`,
    ),
    Buffer.from('89504e47', 'hex'),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await env.app.inject({
    method: 'POST',
    url: `/api/workspaces/${workspaceId}/files`,
    payload,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, ...bearer(user) },
  });
  return res.json<FileInfo>();
}

const age = (days: number) => new Date(Date.now() - days * 86_400_000);

describe('live updates (SSE)', () => {
  it('streams change events of the workspace to its members', async () => {
    baseUrl ??= await env.app.listen({ port: 0, host: '127.0.0.1' });
    const alice = await registerUser(env);
    const bob = await inviteAndRegister(env, alice);

    const controller = new AbortController();
    const res = await fetch(`${baseUrl}/api/events?workspaceId=${alice.workspaceId}`, {
      headers: bearer(bob),
      signal: controller.signal,
    });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let received = '';
    const readUntil = async (needle: string) => {
      while (!received.includes(needle)) {
        const { value, done } = await reader.read();
        if (done) break;
        received += decoder.decode(value);
      }
    };
    await readUntil('event: ready');

    const page = await createPage(alice, { title: 'Nouvelle', visibility: 'workspace' });
    await readUntil(page.id);
    expect(received).toContain('"type":"pages-changed"');
    controller.abort();

    // Non-members are refused.
    const bobOnly = (
      await env.app.inject({
        method: 'POST',
        url: '/api/workspaces',
        headers: bearer(bob),
        payload: { name: 'Perso' },
      })
    ).json<Workspace>();
    const outsider = await fetch(`${baseUrl}/api/events?workspaceId=${bobOnly.id}`, {
      headers: bearer(alice),
    });
    expect(outsider.status).toBe(404);
  });
});

describe('backlinks', () => {
  it('lists visible pages linking to a page', async () => {
    const alice = await registerUser(env);
    const target = await createPage(alice, { title: 'Cible', visibility: 'workspace' });
    const shared = await createPage(alice, { title: 'Source partagée', visibility: 'workspace' });
    const secret = await createPage(alice, { title: 'Source privée' });
    await env.ctx.db.insert(pageLinks).values([
      { sourcePageId: shared.id, targetPageId: target.id },
      { sourcePageId: secret.id, targetPageId: target.id },
    ]);
    const bob = await inviteAndRegister(env, alice);
    const get = (u: TestUser) =>
      env.app
        .inject({ method: 'GET', url: `/api/pages/${target.id}/backlinks`, headers: bearer(u) })
        .then((r) => r.json<Backlink[]>());
    expect((await get(alice)).map((b) => b.title).sort()).toEqual([
      'Source partagée',
      'Source privée',
    ]);
    expect((await get(bob)).map((b) => b.title)).toEqual(['Source partagée']);
  });
});

describe('maintenance', () => {
  it('purges pages that stayed in the trash longer than the retention', async () => {
    const user = await registerUser(env);
    const old = await createPage(user, { title: 'Vieille' });
    const child = await createPage(user, { title: 'Enfant', parentId: old.id });
    const recent = await createPage(user, { title: 'Récente' });
    const file = await upload(user);
    await env.ctx.db.update(files).set({ pageId: child.id }).where(eq(files.id, file.id));
    for (const p of [old, recent])
      await env.app.inject({ method: 'DELETE', url: `/api/pages/${p.id}`, headers: bearer(user) });
    await env.ctx.db
      .update(pages)
      .set({ deletedAt: age(40) })
      .where(eq(pages.id, old.id));
    await env.ctx.db
      .update(pages)
      .set({ deletedAt: age(40) })
      .where(eq(pages.id, child.id));

    expect(await purgeTrash(env.ctx)).toEqual({ pages: 2, files: 1 });
    const left = await env.ctx.db
      .select({ title: pages.title })
      .from(pages)
      .where(eq(pages.workspaceId, user.workspaceId));
    expect(left.map((p) => p.title)).toEqual(['Récente']);
    expect(await env.ctx.db.select().from(files).where(eq(files.id, file.id))).toEqual([]);
  });

  it('deletes unreferenced files after the grace period only', async () => {
    const user = await registerUser(env);
    const page = await createPage(user, { title: 'Avec image' });
    const used = await upload(user);
    const cover = await upload(user);
    const orphan = await upload(user);
    const fresh = await upload(user);
    await env.ctx.db
      .update(pageContents)
      .set({ fileIds: [used.id] })
      .where(eq(pageContents.pageId, page.id));
    await env.ctx.db.update(pages).set({ coverFileId: cover.id }).where(eq(pages.id, page.id));
    for (const f of [used, cover, orphan])
      await env.ctx.db
        .update(files)
        .set({ createdAt: age(3) })
        .where(eq(files.id, f.id));

    expect(await purgeOrphanFiles(env.ctx)).toBe(1);
    const remaining = (await env.ctx.db.select({ id: files.id }).from(files))
      .map((f) => f.id)
      .sort();
    expect(remaining).toEqual([used.id, cover.id, fresh.id].sort());
    // The stored object is gone too.
    const content = await env.app.inject({ method: 'GET', url: orphan.url });
    expect(content.statusCode).toBe(404);
  });

  it('reindexes documents stored before file tracking, and waits for it before cleaning', async () => {
    const user = await registerUser(env);
    const page = await createPage(user, { title: 'Ancienne page' });
    const file = await upload(user);
    await env.ctx.db
      .update(files)
      .set({ createdAt: age(3) })
      .where(eq(files.id, file.id));

    const doc = new Y.Doc();
    const group = new Y.XmlElement('blockGroup');
    const container = new Y.XmlElement('blockContainer');
    const image = new Y.XmlElement('image');
    image.setAttribute('url', `/api/files/${file.id}`);
    const para = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    para.insert(0, [text]);
    container.insert(0, [para, image]);
    group.insert(0, [container]);
    doc.getXmlFragment(PAGE_FRAGMENT).insert(0, [group]);
    text.insert(0, 'texte historique');
    await env.ctx.db
      .update(pageContents)
      .set({ ydoc: Buffer.from(Y.encodeStateAsUpdate(doc)), fileIds: null, contentText: '' })
      .where(eq(pageContents.pageId, page.id));

    expect(await purgeOrphanFiles(env.ctx)).toBeNull(); // not indexed yet: nothing deleted
    expect(await reindexPages(env.ctx)).toBe(1);
    const [row] = await env.ctx.db
      .select()
      .from(pageContents)
      .where(eq(pageContents.pageId, page.id));
    expect(row).toMatchObject({ contentText: 'texte historique', fileIds: [file.id] });
    expect(await purgeOrphanFiles(env.ctx)).toBe(0);
  });
});

describe('workspace management', () => {
  it('refuses to delete the last workspace and cleans stored files on deletion', async () => {
    const user = await registerUser(env);
    const last = await env.app.inject({
      method: 'DELETE',
      url: `/api/workspaces/${user.workspaceId}`,
      headers: bearer(user),
    });
    expect(last.json().error.code).toBe('LAST_WORKSPACE');

    const ws = (
      await env.app.inject({
        method: 'POST',
        url: '/api/workspaces',
        headers: bearer(user),
        payload: { name: 'Projet X', icon: '🚀' },
      })
    ).json<Workspace>();
    expect(ws).toMatchObject({ name: 'Projet X', icon: '🚀', role: 'owner' });
    await upload(user, ws.id);
    const del = await env.app.inject({
      method: 'DELETE',
      url: `/api/workspaces/${ws.id}`,
      headers: bearer(user),
    });
    expect(del.statusCode).toBe(204);
    const jobs = await env.ctx.queue.getJobs(['waiting', 'delayed', 'prioritized']);
    expect(jobs.find((j) => j.name === 'storage.delete')?.data.keys).toHaveLength(1);
  });
});
