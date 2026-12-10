import { HocuspocusProvider } from '@hocuspocus/provider';
import type { Server } from '@hocuspocus/server';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { pageContents, pageVersions } from '@novio/db';
import {
  PAGE_FRAGMENT,
  WHITEBOARD_ELEMENTS,
  pageDocumentName,
  type Page,
  type PublicLink,
  type PublicPage,
  type VersionSummary,
} from '@novio/shared';
import { createCollabServer } from '../src/collab/server';
import { bearer, inviteAndRegister, registerUser, setupTestApp, type TestUser } from './helpers';

const COLLAB_PORT = 33_000 + Math.floor(Math.random() * 1000);
const env = setupTestApp({ COLLAB_PORT: String(COLLAB_PORT), HOST: '127.0.0.1' });
let collab: Server | null = null;
afterAll(async () => {
  await collab?.destroy();
});

async function createPage(user: TestUser, body: Record<string, unknown>) {
  const res = await env.app.inject({
    method: 'POST',
    url: `/api/workspaces/${user.workspaceId}/pages`,
    headers: bearer(user),
    payload: body,
  });
  return res.json<Page>();
}

/** Builds a BlockNote-shaped document with one paragraph per line. */
function docWith(lines: string[], threads = false) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment(PAGE_FRAGMENT);
  const group = new Y.XmlElement('blockGroup');
  fragment.insert(0, [group]);
  for (const line of lines) addLine(group, line);
  if (threads) doc.getMap('threads').set('t1', { comment: 'confidentiel' });
  return doc;
}
function addLine(group: Y.XmlElement, line: string) {
  const container = new Y.XmlElement('blockContainer');
  const paragraph = new Y.XmlElement('paragraph');
  const text = new Y.XmlText();
  paragraph.insert(0, [text]);
  container.insert(0, [paragraph]);
  group.insert(group.length, [container]);
  text.insert(0, line);
}
const textOf = (doc: Y.Doc) => doc.getXmlFragment(PAGE_FRAGMENT).toString();
const contentText = async (pageId: string) =>
  (await env.ctx.db.select().from(pageContents).where(eq(pageContents.pageId, pageId)))[0]
    ?.contentText ?? '';

describe('version history', () => {
  it('restores directly when no collaboration server is running', async () => {
    const user = await registerUser(env);
    const page = await createPage(user, { title: 'Hors ligne' });
    const v1 = docWith(['première version']);
    const [version] = await env.ctx.db
      .insert(pageVersions)
      .values({
        pageId: page.id,
        ydoc: Buffer.from(Y.encodeStateAsUpdate(v1)),
        title: 'Titre v1',
        contentText: 'première version',
      })
      .returning();
    await env.ctx.db
      .update(pageContents)
      .set({
        ydoc: Buffer.from(Y.encodeStateAsUpdate(docWith(['version actuelle']))),
        contentText: 'version actuelle',
        fileIds: [],
      })
      .where(eq(pageContents.pageId, page.id));

    const res = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/versions/${version!.id}/restore`,
      headers: bearer(user),
    });
    expect(res.statusCode).toBe(204);
    expect(await contentText(page.id)).toBe('première version');
    const list = (
      await env.app.inject({
        method: 'GET',
        url: `/api/pages/${page.id}/versions`,
        headers: bearer(user),
      })
    ).json<VersionSummary[]>();
    expect(list.map((v) => [v.reason, v.preview])).toEqual([
      ['restore', 'version actuelle'],
      ['auto', 'première version'],
    ]);
    const detail = await env.app.inject({
      method: 'GET',
      url: `/api/pages/${page.id}`,
      headers: bearer(user),
    });
    expect(detail.json<Page>().title).toBe('Titre v1');
  });

  it('takes snapshots while editing and restores into the live document', async () => {
    collab ??= createCollabServer(env.ctx);
    await collab.listen();
    const user = await registerUser(env);
    const page = await createPage(user, { title: 'Vivante' });
    const document = new Y.Doc();
    const provider = new HocuspocusProvider({
      url: `ws://127.0.0.1:${COLLAB_PORT}`,
      name: pageDocumentName(page.id),
      document,
      token: user.accessToken,
    });
    await new Promise<void>((resolve) => provider.on('synced', () => resolve()));

    const fragment = document.getXmlFragment(PAGE_FRAGMENT);
    const group = new Y.XmlElement('blockGroup');
    fragment.insert(0, [group]);
    addLine(group, 'texte initial');
    await expect
      .poll(() => contentText(page.id), { timeout: 15_000, interval: 250 })
      .toBe('texte initial');
    const versions = (
      await env.app.inject({
        method: 'GET',
        url: `/api/pages/${page.id}/versions`,
        headers: bearer(user),
      })
    ).json<VersionSummary[]>();
    expect(versions).toHaveLength(1); // first snapshot as soon as the page has content

    addLine(group, 'ajout ultérieur');
    await expect
      .poll(() => contentText(page.id), { timeout: 15_000, interval: 250 })
      .toContain('ajout ultérieur');
    // Within VERSION_INTERVAL_MINUTES: no new automatic snapshot.
    expect(
      (await env.ctx.db.select().from(pageVersions).where(eq(pageVersions.pageId, page.id))).length,
    ).toBe(1);

    const res = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/versions/${versions[0]!.id}/restore`,
      headers: bearer(user),
    });
    expect(res.statusCode).toBe(204);
    // The open editor receives the restored content live.
    await expect.poll(() => textOf(document), { timeout: 10_000 }).not.toContain('ajout ultérieur');
    expect(textOf(document)).toContain('texte initial');
    await expect
      .poll(() => contentText(page.id), { timeout: 15_000, interval: 250 })
      .toBe('texte initial');
    const after = (
      await env.app.inject({
        method: 'GET',
        url: `/api/pages/${page.id}/versions`,
        headers: bearer(user),
      })
    ).json<VersionSummary[]>();
    expect(after[0]).toMatchObject({ reason: 'restore', preview: 'texte initial ajout ultérieur' });
    provider.destroy();
  }, 40_000);

  it('keeps versions of a whiteboard holding only shapes, and restores them', async () => {
    // Collaboration server started by the previous test.
    if (!collab) {
      collab = createCollabServer(env.ctx);
      await collab.listen();
    }
    const user = await registerUser(env);
    const page = await createPage(user, { title: 'Croquis', kind: 'whiteboard' });
    const document = new Y.Doc();
    const provider = new HocuspocusProvider({
      url: `ws://127.0.0.1:${COLLAB_PORT}`,
      name: pageDocumentName(page.id),
      document,
      token: user.accessToken,
    });
    await new Promise<void>((resolve) => provider.on('synced', () => resolve()));
    const elements = document.getMap<{ id: string; type: string; width: number; version: number }>(
      WHITEBOARD_ELEMENTS,
    );
    const versionsOf = () =>
      env.ctx.db.select().from(pageVersions).where(eq(pageVersions.pageId, page.id));

    // No text at all: a first version anyway.
    elements.set('box', { id: 'box', type: 'rectangle', width: 100, version: 1 });
    await expect
      .poll(async () => (await versionsOf()).length, { timeout: 15_000, interval: 250 })
      .toBe(1);
    // Older than VERSION_INTERVAL_MINUTES: the next change of the drawing is a new version.
    await env.ctx.db
      .update(pageVersions)
      .set({ createdAt: new Date(Date.now() - 24 * 3600_000) })
      .where(eq(pageVersions.pageId, page.id));
    elements.set('box', { id: 'box', type: 'rectangle', width: 300, version: 2 });
    await expect
      .poll(async () => (await versionsOf()).length, { timeout: 15_000, interval: 250 })
      .toBe(2);

    const [first] = (
      await env.app.inject({
        method: 'GET',
        url: `/api/pages/${page.id}/versions`,
        headers: bearer(user),
      })
    )
      .json<VersionSummary[]>()
      .slice(-1);
    const res = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/versions/${first!.id}/restore`,
      headers: bearer(user),
    });
    expect(res.statusCode).toBe(204);
    await expect.poll(() => elements.get('box')?.width, { timeout: 10_000 }).toBe(100);
    provider.destroy();
  }, 40_000);

  it('refuses restores on locked pages and for readers', async () => {
    const alice = await registerUser(env);
    const page = await createPage(alice, { title: 'Protégée', visibility: 'workspace' });
    const [version] = await env.ctx.db
      .insert(pageVersions)
      .values({
        pageId: page.id,
        ydoc: Buffer.from(Y.encodeStateAsUpdate(docWith(['x']))),
        title: 'Protégée',
      })
      .returning();
    const guest = await inviteAndRegister(env, alice, 'guest');
    await env.app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/permissions`,
      headers: bearer(alice),
      payload: { email: guest.email, role: 'read' },
    });
    const asGuest = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/versions/${version!.id}/restore`,
      headers: bearer(guest),
    });
    expect(asGuest.statusCode).toBe(403);
    await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${page.id}`,
      headers: bearer(alice),
      payload: { locked: true },
    });
    const locked = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/versions/${version!.id}/restore`,
      headers: bearer(alice),
    });
    expect(locked.statusCode).toBe(423);
  });
});

describe('public links', () => {
  it('shows the page with its own width, otherwise the publisher’s default width', async () => {
    const alice = await registerUser(env);
    const page = await createPage(alice, { title: 'Large' });
    const as = (method: 'PATCH' | 'PUT', url: string, payload: object) =>
      env.app.inject({ method, url, headers: bearer(alice), payload });
    await as('PATCH', '/api/me', { preferences: { editor: { width: 'wide' } } });
    const link = (await as('PUT', `/api/pages/${page.id}/public-link`, {})).json<PublicLink>();
    const token = link.url!.split('/s/')[1]!;
    const width = async () =>
      (await env.app.inject({ method: 'GET', url: `/api/public/${token}` })).json<PublicPage>().page
        .width;
    // Anonymous visitors see what the publisher sees.
    expect(await width()).toBe('wide');
    await as('PATCH', `/api/pages/${page.id}`, { width: 'full' });
    expect(await width()).toBe('full');
    await as('PATCH', `/api/pages/${page.id}`, { width: null });
    expect(await width()).toBe('wide');
  });

  it('publishes a page (and sub-pages) read-only without comments, then revokes it', async () => {
    const alice = await registerUser(env);
    const root = await createPage(alice, { title: 'Guide public', icon: '📘' });
    const child = await createPage(alice, { title: 'Chapitre 1', parentId: root.id });
    const other = await createPage(alice, { title: 'Hors partage' });
    await env.ctx.db
      .update(pageContents)
      .set({ ydoc: Buffer.from(Y.encodeStateAsUpdate(docWith(['Bienvenue'], true))), fileIds: [] })
      .where(eq(pageContents.pageId, root.id));

    const enable = await env.app.inject({
      method: 'PUT',
      url: `/api/pages/${root.id}/public-link`,
      headers: bearer(alice),
      payload: { includeSubpages: true },
    });
    const link = enable.json<PublicLink>();
    expect(link).toMatchObject({ enabled: true, includeSubpages: true });
    const token = link.url!.split('/s/')[1]!;

    const pub = await env.app.inject({ method: 'GET', url: `/api/public/${token}` });
    expect(pub.headers['x-robots-tag']).toContain('noindex');
    const body = pub.json<PublicPage>();
    expect(body.page).toMatchObject({ title: 'Guide public', icon: '📘' });
    expect(body.children.map((c) => c.title)).toEqual(['Chapitre 1']);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(body.ydoc!, 'base64'));
    expect(textOf(doc)).toContain('Bienvenue');
    expect(doc.getMap('threads').size).toBe(0); // comments are never published

    const sub = await env.app.inject({
      method: 'GET',
      url: `/api/public/${token}?pageId=${child.id}`,
    });
    expect(sub.json<PublicPage>().breadcrumb.map((b) => b.title)).toEqual(['Guide public']);
    expect(
      (await env.app.inject({ method: 'GET', url: `/api/public/${token}?pageId=${other.id}` }))
        .statusCode,
    ).toBe(404);

    // Without sub-pages, children are hidden and unreachable.
    await env.app.inject({
      method: 'PUT',
      url: `/api/pages/${root.id}/public-link`,
      headers: bearer(alice),
      payload: { includeSubpages: false },
    });
    expect(
      (await env.app.inject({ method: 'GET', url: `/api/public/${token}` })).json<PublicPage>()
        .children,
    ).toEqual([]);
    expect(
      (await env.app.inject({ method: 'GET', url: `/api/public/${token}?pageId=${child.id}` }))
        .statusCode,
    ).toBe(404);

    await env.app.inject({
      method: 'DELETE',
      url: `/api/pages/${root.id}/public-link`,
      headers: bearer(alice),
    });
    expect((await env.app.inject({ method: 'GET', url: `/api/public/${token}` })).statusCode).toBe(
      404,
    );
  });

  it('only serves files used by published pages, and guests cannot publish', async () => {
    const alice = await registerUser(env);
    const page = await createPage(alice, { title: 'Avec image', visibility: 'workspace' });
    const fileId = '01923456-7890-7abc-8def-0123456789ab';
    const { files } = await import('@novio/db');
    await env.ctx.db.insert(files).values([
      {
        id: fileId,
        workspaceId: alice.workspaceId,
        storage: 'local',
        storageKey: 'k1',
        filename: 'a.png',
        mime: 'image/png',
        size: 1,
        sha256: 'x',
      },
      {
        id: '01923456-7890-7abc-8def-0123456789ac',
        workspaceId: alice.workspaceId,
        storage: 'local',
        storageKey: 'k2',
        filename: 'b.png',
        mime: 'image/png',
        size: 1,
        sha256: 'y',
      },
    ]);
    await env.ctx.db
      .update(pageContents)
      .set({ fileIds: [fileId] })
      .where(eq(pageContents.pageId, page.id));
    const link = (
      await env.app.inject({
        method: 'PUT',
        url: `/api/pages/${page.id}/public-link`,
        headers: bearer(alice),
        payload: {},
      })
    ).json<PublicLink>();
    const token = link.url!.split('/s/')[1]!;
    const ok = await env.app.inject({ method: 'GET', url: `/api/public/${token}/files/${fileId}` });
    expect(ok.json().url).toContain(`/api/files/${fileId}/content`);
    expect(
      (
        await env.app.inject({
          method: 'GET',
          url: `/api/public/${token}/files/01923456-7890-7abc-8def-0123456789ac`,
        })
      ).statusCode,
    ).toBe(404);

    const guest = await inviteAndRegister(env, alice, 'guest');
    await env.app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/permissions`,
      headers: bearer(alice),
      payload: { email: guest.email, role: 'edit' },
    });
    const denied = await env.app.inject({
      method: 'PUT',
      url: `/api/pages/${page.id}/public-link`,
      headers: bearer(guest),
      payload: {},
    });
    expect(denied.statusCode).toBe(403);
  });
});
