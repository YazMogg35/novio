import { HocuspocusProvider } from '@hocuspocus/provider';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { pageContents, pageLinks } from '@novio/db';
import { PAGE_FRAGMENT, pageDocumentName, type Page, type SearchResult } from '@novio/shared';
import type { Server } from '@hocuspocus/server';
import { createCollabServer } from '../src/collab/server';
import { bearer, inviteAndRegister, registerUser, setupTestApp, type TestUser } from './helpers';

const COLLAB_PORT = 31_000 + Math.floor(Math.random() * 1000);
const env = setupTestApp({ COLLAB_PORT: String(COLLAB_PORT), HOST: '127.0.0.1' });
let collab: Server;

afterAll(async () => {
  await collab?.destroy();
});

async function ensureCollab() {
  if (!collab) {
    collab = createCollabServer(env.ctx);
    await collab.listen();
  }
}

async function createPage(user: TestUser, body: Record<string, unknown>) {
  const res = await env.app.inject({
    method: 'POST',
    url: `/api/workspaces/${user.workspaceId}/pages`,
    headers: bearer(user),
    payload: body,
  });
  return res.json<Page>();
}

/** Opens a page over WebSocket like the editor does and waits for the initial sync. */
async function connect(pageId: string, token: string) {
  const document = new Y.Doc();
  const provider = new HocuspocusProvider({
    url: `ws://127.0.0.1:${COLLAB_PORT}`,
    name: pageDocumentName(pageId),
    document,
    token,
  });
  // Same as the editor: when the server resets the document (access changed), re-authenticate.
  provider.on('close', ({ event }: { event: { reason?: string } }) => {
    if (event.reason === 'Reset Connection') {
      setTimeout(() => {
        // Re-authenticate on the same socket (detach() would send a close that the server may apply
        // to the new connection).
        void provider.sendToken().then(() => provider.startSync());
      }, 100);
    }
  });
  const outcome = await new Promise<'synced' | 'denied'>((resolve) => {
    provider.on('synced', () => resolve('synced'));
    provider.on('authenticationFailed', () => resolve('denied'));
  });
  return { document, provider, outcome };
}

/** Writes a BlockNote-shaped paragraph (optionally with a page link) into the fragment. */
function writeParagraph(doc: Y.Doc, text: string, linkTo?: string) {
  const fragment = doc.getXmlFragment(PAGE_FRAGMENT);
  const group = new Y.XmlElement('blockGroup');
  const container = new Y.XmlElement('blockContainer');
  const paragraph = new Y.XmlElement('paragraph');
  const t = new Y.XmlText();
  paragraph.insert(0, [t]);
  if (linkTo) {
    const mention = new Y.XmlElement('pageMention');
    mention.setAttribute('pageId', linkTo);
    paragraph.insert(1, [mention]);
  }
  container.insert(0, [paragraph]);
  group.insert(0, [container]);
  fragment.insert(0, [group]);
  t.insert(0, text);
}

const search = async (user: TestUser, q: string) =>
  (
    await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${user.workspaceId}/search?q=${encodeURIComponent(q)}`,
      headers: bearer(user),
    })
  ).json<SearchResult[]>();

describe('collaboration server', () => {
  it('rejects invalid tokens and pages the user cannot see', async () => {
    await ensureCollab();
    const alice = await registerUser(env);
    const secret = await createPage(alice, { title: 'Secret' });
    const bob = await inviteAndRegister(env, alice);

    const bad = await connect(secret.id, 'not-a-token');
    expect(bad.outcome).toBe('denied');
    bad.provider.destroy();

    const hidden = await connect(secret.id, bob.accessToken);
    expect(hidden.outcome).toBe('denied');
    hidden.provider.destroy();
  });

  it('persists edits, derives searchable text and page links', async () => {
    await ensureCollab();
    const user = await registerUser(env);
    const target = await createPage(user, { title: 'Feuille de route' });
    const page = await createPage(user, { title: 'Compte rendu' });

    const a = await connect(page.id, user.accessToken);
    expect(a.outcome).toBe('synced');
    writeParagraph(a.document, 'Décisions : migrer la base vers PostgreSQL 16', target.id);

    // Persistence is debounced (2 s): wait until the derived text lands in the database.
    await expect
      .poll(
        async () =>
          (await env.ctx.db.select().from(pageContents).where(eq(pageContents.pageId, page.id)))[0]
            ?.contentText,
        { timeout: 15_000, interval: 250 },
      )
      .toContain('PostgreSQL');
    a.provider.destroy();

    const links = await env.ctx.db
      .select()
      .from(pageLinks)
      .where(eq(pageLinks.sourcePageId, page.id));
    expect(links.map((l) => l.targetPageId)).toEqual([target.id]);

    // A second client receives the stored document.
    const b = await connect(page.id, user.accessToken);
    expect(b.document.getXmlFragment(PAGE_FRAGMENT).toString()).toContain('PostgreSQL');
    b.provider.destroy();

    // Full-text search: accent-insensitive, prefix matching, highlighted excerpt.
    const results = await search(user, 'decision migr');
    expect(results.map((r) => r.title)).toEqual(['Compte rendu']);
    expect(results[0]!.snippet).toContain('««Décisions»»');
    expect((await search(user, 'feuille')).map((r) => r.title)).toEqual(['Feuille de route']);
    expect(await search(user, '  ')).toEqual([]);
  }, 30_000);
});

describe('search permissions', () => {
  it('never returns private pages of other members or trashed pages', async () => {
    const alice = await registerUser(env);
    await createPage(alice, { title: 'Budget privé' });
    await createPage(alice, { title: 'Budget partagé', visibility: 'workspace' });
    const trashed = await createPage(alice, { title: 'Budget supprimé', visibility: 'workspace' });
    await env.app.inject({
      method: 'DELETE',
      url: `/api/pages/${trashed.id}`,
      headers: bearer(alice),
    });
    const bob = await inviteAndRegister(env, alice);

    expect((await search(alice, 'budget')).map((r) => r.title).sort()).toEqual([
      'Budget partagé',
      'Budget privé',
    ]);
    const bobResults = await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${alice.workspaceId}/search?q=budget`,
      headers: bearer(bob),
    });
    expect(bobResults.json<SearchResult[]>().map((r) => r.title)).toEqual(['Budget partagé']);
  });
});

/** Adds a paragraph containing an @mention of `userId`. */
function writeMention(doc: Y.Doc, userId: string, name: string) {
  const fragment = doc.getXmlFragment(PAGE_FRAGMENT);
  const group = new Y.XmlElement('blockGroup');
  const container = new Y.XmlElement('blockContainer');
  const paragraph = new Y.XmlElement('paragraph');
  const mention = new Y.XmlElement('userMention');
  mention.setAttribute('userId', userId);
  mention.setAttribute('name', name);
  paragraph.insert(0, [new Y.XmlText('Pour '), mention]);
  container.insert(0, [paragraph]);
  group.insert(0, [container]);
  fragment.insert(fragment.length, [group]);
}

describe('mentions and locking', () => {
  it('notifies mentioned people once, only if they can see the page', async () => {
    await ensureCollab();
    const alice = await registerUser(env);
    const bob = await inviteAndRegister(env, alice);
    const guest = await inviteAndRegister(env, alice, 'guest');
    const page = await createPage(alice, { title: 'Planning', visibility: 'workspace' });

    const a = await connect(page.id, alice.accessToken);
    writeMention(a.document, bob.id, 'Bob');
    writeMention(a.document, guest.id, 'Invité');
    const unreadOf = async (u: TestUser) =>
      (
        await env.app.inject({
          method: 'GET',
          url: `/api/notifications?workspaceId=${alice.workspaceId}`,
          headers: bearer(u),
        })
      ).json<{ unread: number; items: { type: string }[] }>();
    await expect
      .poll(async () => (await unreadOf(bob)).unread, { timeout: 15_000, interval: 250 })
      .toBe(1);
    expect((await unreadOf(bob)).items[0]!.type).toBe('mention');

    // Further edits do not notify again; the guest (no access) is never notified.
    writeParagraph(a.document, 'encore du texte');
    await new Promise((r) => setTimeout(r, 3000));
    expect((await unreadOf(bob)).unread).toBe(1);
    expect((await unreadOf(guest)).unread).toBe(0);
    a.provider.destroy();
  }, 30_000);

  it('makes open editors read-only as soon as the page is locked', async () => {
    await ensureCollab();
    const user = await registerUser(env);
    const page = await createPage(user, { title: 'Verrou' });
    const a = await connect(page.id, user.accessToken);
    writeParagraph(a.document, 'avant verrouillage');
    await expect
      .poll(
        async () =>
          (await env.ctx.db.select().from(pageContents).where(eq(pageContents.pageId, page.id)))[0]
            ?.contentText,
        {
          timeout: 15_000,
          interval: 250,
        },
      )
      .toContain('avant');

    // Locking closes open connections; they come back read-only and later edits are ignored.
    const reauthenticated = new Promise<void>((resolve) =>
      a.provider.on('authenticated', () => resolve()),
    );
    await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${page.id}`,
      headers: bearer(user),
      payload: { locked: true },
    });
    await reauthenticated;
    writeParagraph(a.document, 'après verrouillage');
    await new Promise((r) => setTimeout(r, 3500));
    const [row] = await env.ctx.db
      .select()
      .from(pageContents)
      .where(eq(pageContents.pageId, page.id));
    expect(row!.contentText).not.toContain('après');
    a.provider.destroy();
  }, 30_000);
});

describe('access changes', () => {
  it('resumes syncing an open editor once the page is unlocked', async () => {
    await ensureCollab();
    const alice = await registerUser(env);
    const page = await createPage(alice, { title: 'Partagée en direct', visibility: 'workspace' });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${page.id}`,
      headers: bearer(alice),
      payload: { locked: true },
    });
    const a = await connect(page.id, alice.accessToken);
    const reauthenticated = new Promise<void>((resolve) =>
      a.provider.on('authenticated', () => resolve()),
    );
    await env.app.inject({
      method: 'PATCH',
      url: `/api/pages/${page.id}`,
      headers: bearer(alice),
      payload: { locked: false },
    });
    await reauthenticated;
    await new Promise((r) => setTimeout(r, 500));
    writeParagraph(a.document, 'écrit après la réinitialisation');
    await expect
      .poll(
        async () =>
          (await env.ctx.db.select().from(pageContents).where(eq(pageContents.pageId, page.id)))[0]
            ?.contentText,
        {
          timeout: 15_000,
          interval: 250,
        },
      )
      .toContain('après la réinitialisation');
    a.provider.destroy();
  }, 30_000);
});

describe('flush before copy', () => {
  it('duplicating right after an edit includes the edit', async () => {
    await ensureCollab();
    const user = await registerUser(env);
    const page = await createPage(user, { title: 'Original' });
    const a = await connect(page.id, user.accessToken);
    writeParagraph(a.document, 'tapé à la dernière seconde');
    await new Promise((r) => setTimeout(r, 200)); // reaches the server, still debounced (2 s)
    const dup = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/duplicate`,
      headers: bearer(user),
    });
    const [copy] = await env.ctx.db
      .select()
      .from(pageContents)
      .where(eq(pageContents.pageId, dup.json<Page>().id));
    expect(copy!.contentText).toContain('dernière seconde');
    a.provider.destroy();
  }, 30_000);
});
