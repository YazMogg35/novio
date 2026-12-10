// Access rules found weak by the security review of December 2026: files follow the access to
// their page, and documents open in real time lose access as soon as the person does.
import { HocuspocusProvider } from '@hocuspocus/provider';
import type { Server } from '@hocuspocus/server';
import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { users } from '@novio/db';
import {
  PAGE_FRAGMENT,
  WHITEBOARD_ELEMENTS,
  WHITEBOARD_FILES,
  pageDocumentName,
  type FileInfo,
  type Page,
  type PublicLink,
  type PublicPage,
  type StorageUsage,
} from '@novio/shared';
import { createCollabServer } from '../src/collab/server';
import { bearer, inviteAndRegister, registerUser, setupTestApp, type TestUser } from './helpers';

const COLLAB_PORT = 34_000 + Math.floor(Math.random() * 1000);
const env = setupTestApp({
  COLLAB_PORT: String(COLLAB_PORT),
  HOST: '127.0.0.1',
  COLLAB_RECHECK_SECONDS: '1',
});
let collab: Server | null = null;
afterAll(async () => {
  await collab?.destroy();
});
// Documents are stored a moment after the last change: the next test (which empties the database)
// waits for that.
afterEach(async () => {
  if (collab)
    await expect
      .poll(() => collab!.hocuspocus.getDocumentsCount(), { timeout: 20_000, interval: 100 })
      .toBe(0);
}, 30_000);
async function startCollab() {
  if (collab) return;
  collab = createCollabServer(env.ctx);
  await collab.listen();
}

const call = (
  user: TestUser | null,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
) =>
  env.app.inject({
    method,
    url,
    ...(user ? { headers: bearer(user) } : {}),
    ...(payload ? { payload } : {}),
  });

async function createPage(user: TestUser, body: Record<string, unknown>, workspaceId?: string) {
  const res = await call(
    user,
    'POST',
    `/api/workspaces/${workspaceId ?? user.workspaceId}/pages`,
    body,
  );
  if (res.statusCode !== 201) throw new Error(`${res.statusCode} ${res.body}`);
  return res.json<Page>();
}

async function upload(user: TestUser, workspaceId: string, pageId: string, name: string) {
  const boundary = '----novio-test';
  const res = await env.app.inject({
    method: 'POST',
    url: `/api/workspaces/${workspaceId}/files`,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, ...bearer(user) },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="pageId"\r\n\r\n${pageId}\r\n` +
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n`,
      ),
      Buffer.from(`contenu de ${name}`),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  if (res.statusCode !== 201) throw new Error(`${res.statusCode} ${res.body}`);
  return res.json<FileInfo>();
}

const fileStatus = async (user: TestUser, fileId: string) =>
  (await call(user, 'GET', `/api/files/${fileId}`)).statusCode;

async function outsider(admin: TestUser) {
  await call(admin, 'PATCH', '/api/admin/settings', { registrationMode: 'open' });
  return registerUser(env);
}

describe('files follow the access to their page', () => {
  it('hides the files of a private page from other members and guests', async () => {
    const alice = await registerUser(env);
    const bob = await inviteAndRegister(env, alice, 'member');
    const carol = await inviteAndRegister(env, alice, 'guest');
    const secret = await createPage(alice, { title: 'Paie', visibility: 'private' });
    const shared = await createPage(alice, { title: 'Équipe', visibility: 'workspace' });
    const payroll = await upload(alice, alice.workspaceId, secret.id, 'paie.txt');
    const notice = await upload(alice, alice.workspaceId, shared.id, 'note.txt');

    expect(await fileStatus(alice, payroll.id)).toBe(200);
    expect(await fileStatus(bob, payroll.id)).toBe(404);
    expect(await fileStatus(carol, payroll.id)).toBe(404);
    // A page of the workspace: members, not guests.
    expect(await fileStatus(bob, notice.id)).toBe(200);
    expect(await fileStatus(carol, notice.id)).toBe(404);

    // The list of the largest files names only what the member can open.
    const usage = (
      await call(bob, 'GET', `/api/workspaces/${alice.workspaceId}/storage`)
    ).json<StorageUsage>();
    expect(usage.fileCount).toBe(2);
    expect(usage.largest.map((f) => f.filename)).toEqual(['note.txt']);

    // Shared with the guest: the file comes with the page, and goes away with it.
    await call(alice, 'POST', `/api/pages/${secret.id}/permissions`, {
      email: carol.email,
      role: 'read',
    });
    expect(await fileStatus(carol, payroll.id)).toBe(200);
    await call(alice, 'DELETE', `/api/pages/${secret.id}/permissions/${carol.id}`);
    expect(await fileStatus(carol, payroll.id)).toBe(404);
  });

  it('gives a file shown by another page (copied block, cover) to those who see that page', async () => {
    const alice = await registerUser(env);
    const bob = await inviteAndRegister(env, alice, 'member');
    const draft = await createPage(alice, { title: 'Brouillon', visibility: 'private' });
    const image = await upload(alice, alice.workspaceId, draft.id, 'schema.txt');
    expect(await fileStatus(bob, image.id)).toBe(404);
    // The author pastes the image into a page of the workspace.
    await createPage(alice, {
      title: 'Publié',
      visibility: 'workspace',
      markdown: `![schéma](/api/files/${image.id})`,
    });
    expect(await fileStatus(bob, image.id)).toBe(200);

    // A cover can only be a file its author may read.
    const other = await upload(alice, alice.workspaceId, draft.id, 'autre.txt');
    const mine = await createPage(bob, { title: 'À Bob', visibility: 'workspace' });
    const cover = await call(bob, 'PATCH', `/api/pages/${mine.id}`, { coverFileId: other.id });
    expect(cover.statusCode).toBe(400);
    expect(await fileStatus(bob, other.id)).toBe(404);
  });

  it('never serves a file of another workspace through a public link', async () => {
    const alice = await registerUser(env);
    const secret = await createPage(alice, { title: 'Contrat', visibility: 'private' });
    const contract = await upload(alice, alice.workspaceId, secret.id, 'contrat.txt');
    const mallory = await outsider(alice);
    expect(await fileStatus(mallory, contract.id)).toBe(404);

    // Mallory shows the id of the file in a page of her own workspace, and publishes it.
    const trap = await createPage(mallory, {
      title: 'Piège',
      markdown: `![x](/api/files/${contract.id})`,
    });
    const link = (
      await call(mallory, 'PUT', `/api/pages/${trap.id}/public-link`, {})
    ).json<PublicLink>();
    const token = link.url!.split('/s/')[1]!;
    const stolen = await call(null, 'GET', `/api/public/${token}/files/${contract.id}`);
    expect(stolen.statusCode).toBe(404);
    expect(await fileStatus(mallory, contract.id)).toBe(404);

    // Her own files are still served by her link.
    const own = await upload(mallory, mallory.workspaceId, trap.id, 'a-moi.txt');
    await call(mallory, 'PATCH', `/api/pages/${trap.id}`, { coverFileId: own.id });
    const served = await call(null, 'GET', `/api/public/${token}/files/${own.id}`);
    expect(served.statusCode).toBe(200);
  });
});

describe('public copy of a whiteboard', () => {
  it('publishes neither erased elements nor embedded web content', async () => {
    await startCollab();
    const alice = await registerUser(env);
    const board = await createPage(alice, { title: 'Plan', kind: 'whiteboard' });
    const { document, provider } = await open(alice, board.id);
    const elements = document.getMap<Record<string, unknown>>(WHITEBOARD_ELEMENTS);
    elements.set('kept', { id: 'kept', type: 'text', text: 'Visible', version: 1 });
    elements.set('gone', { id: 'gone', type: 'text', text: 'Effacé', isDeleted: true, version: 2 });
    elements.set('frame', {
      id: 'frame',
      type: 'iframe',
      version: 1,
      customData: { generationData: { status: 'done', html: '<script>alert(1)</script>' } },
    });
    elements.set('video', { id: 'video', type: 'embeddable', link: 'https://example.com/v' });
    elements.set('old-pic', { id: 'old-pic', type: 'image', fileId: 'f-old', isDeleted: true });
    document
      .getMap(WHITEBOARD_FILES)
      .set('f-old', { mimeType: 'image/png', url: '/x', created: 1 });

    const link = (
      await call(alice, 'PUT', `/api/pages/${board.id}/public-link`, {})
    ).json<PublicLink>();
    const token = link.url!.split('/s/')[1]!;
    await expect
      .poll(
        async () => {
          const page = (await call(null, 'GET', `/api/public/${token}`)).json<PublicPage>();
          const copy = new Y.Doc();
          Y.applyUpdate(copy, Buffer.from(page.ydoc!, 'base64'));
          return {
            elements: [...copy.getMap(WHITEBOARD_ELEMENTS).keys()],
            files: [...copy.getMap(WHITEBOARD_FILES).keys()],
            raw: Buffer.from(page.ydoc!, 'base64').toString('latin1').includes('Effac'),
          };
        },
        { timeout: 15_000, interval: 250 },
      )
      .toEqual({ elements: ['kept'], files: [], raw: false });
    provider.destroy();
  }, 30_000);
});

/** Opens a page in real time, like the editor does. */
async function open(user: { accessToken: string }, pageId: string) {
  const document = new Y.Doc();
  const events: string[] = [];
  const provider = new HocuspocusProvider({
    url: `ws://127.0.0.1:${COLLAB_PORT}`,
    name: pageDocumentName(pageId),
    document,
    token: user.accessToken,
  });
  // Like the web client: asked to authenticate again, it sends its token on the same socket.
  provider.on('close', ({ event }: { event: { reason?: string } }) => {
    events.push('closed');
    if (event.reason === 'Reset Connection')
      setTimeout(() => void provider.sendToken().then(() => provider.startSync()), 50);
  });
  provider.on('authenticationFailed', () => events.push('refused'));
  await new Promise<void>((resolve, reject) => {
    provider.on('synced', () => resolve());
    provider.on('authenticationFailed', () => reject(new Error('refused')));
  });
  return { document, provider, events };
}

const write = (document: Y.Doc, text: string) => {
  const fragment = document.getXmlFragment(PAGE_FRAGMENT);
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  fragment.insert(fragment.length, [paragraph]);
};
const textOf = (document: Y.Doc) => document.getXmlFragment(PAGE_FRAGMENT).toString();

/** OAuth dance of an AI connector (see mcp.test.ts): returns its access token. */
async function connectorToken(user: TestUser) {
  const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
  const reg = await call(null, 'POST', '/api/oauth/register', {
    client_name: 'Claude',
    redirect_uris: [redirectUri],
  });
  const clientId = reg.json<{ client_id: string }>().client_id;
  const verifier = randomBytes(32).toString('base64url');
  const consent = await call(user, 'POST', '/api/oauth/authorize', {
    clientId,
    redirectUri,
    codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
    codeChallengeMethod: 'S256',
    state: 's',
    approve: true,
  });
  const code = new URL(consent.json<{ redirect: string }>().redirect).searchParams.get('code')!;
  const tokens = await env.app.inject({
    method: 'POST',
    url: '/api/oauth/token',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
    }).toString(),
  });
  return tokens.json<{ access_token: string }>().access_token;
}

describe('documents open in real time', () => {
  /** Alice writes after Bob lost access: Bob's open document must not receive it. */
  async function expectCutOff(
    alice: TestUser,
    pageId: string,
    bob: { document: Y.Doc; provider: HocuspocusProvider; events: string[] },
    marker: string,
  ) {
    await expect.poll(() => bob.events.includes('refused'), { timeout: 10_000 }).toBe(true);
    const author = await open(alice, pageId);
    write(author.document, marker);
    write(bob.document, `écrit par l’ancien lecteur ${marker}`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(textOf(bob.document)).not.toContain(`>${marker}<`);
    expect(textOf(author.document)).not.toContain('ancien lecteur');
    author.provider.destroy();
    bob.provider.destroy();
  }

  it('refuses the token of an AI connector', async () => {
    await startCollab();
    const alice = await registerUser(env);
    const page = await createPage(alice, { title: 'Notes' });
    const token = await connectorToken(alice);
    await expect(open({ accessToken: token }, page.id)).rejects.toThrow('refused');
  }, 20_000);

  it('closes when the session ends (logout, revocation)', async () => {
    await startCollab();
    const alice = await registerUser(env);
    const bob = await inviteAndRegister(env, alice, 'member');
    const page = await createPage(alice, { title: 'Équipe', visibility: 'workspace' });
    const reader = await open(bob, page.id);
    const out = await env.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: bob.cookie },
    });
    expect(out.statusCode).toBe(204);
    await expectCutOff(alice, page.id, reader, 'après la déconnexion');
  }, 30_000);

  it('closes when the person is removed from the workspace', async () => {
    await startCollab();
    const alice = await registerUser(env);
    const bob = await inviteAndRegister(env, alice, 'member');
    const page = await createPage(alice, { title: 'Équipe', visibility: 'workspace' });
    const reader = await open(bob, page.id);
    const removed = await call(
      alice,
      'DELETE',
      `/api/workspaces/${alice.workspaceId}/members/${bob.id}`,
    );
    expect(removed.statusCode).toBe(204);
    await expectCutOff(alice, page.id, reader, 'après le retrait');
  }, 30_000);

  it('closes the sub-pages when a page becomes private or a share is removed', async () => {
    await startCollab();
    const alice = await registerUser(env);
    const bob = await inviteAndRegister(env, alice, 'member');
    const carol = await inviteAndRegister(env, alice, 'guest');
    const parent = await createPage(alice, { title: 'Projet', visibility: 'workspace' });
    const child = await createPage(alice, { title: 'Budget', parentId: parent.id });
    await call(alice, 'POST', `/api/pages/${parent.id}/permissions`, {
      email: carol.email,
      role: 'edit',
    });
    const guest = await open(carol, child.id);
    const member = await open(bob, child.id);

    // The share of the parent is removed: the guest was on the sub-page.
    await call(alice, 'DELETE', `/api/pages/${parent.id}/permissions/${carol.id}`);
    await expectCutOff(alice, child.id, guest, 'après le retrait du partage');

    // The parent becomes private: the member was on the sub-page.
    const moved = await call(alice, 'POST', `/api/pages/${parent.id}/move`, {
      parentId: null,
      visibility: 'private',
    });
    expect(moved.statusCode).toBe(200);
    await expectCutOff(alice, child.id, member, 'après le passage en privé');
  }, 40_000);

  it('checks open connections again on its own (account disabled without any event)', async () => {
    await startCollab();
    const alice = await registerUser(env);
    const bob = await inviteAndRegister(env, alice, 'member');
    const page = await createPage(alice, { title: 'Équipe', visibility: 'workspace' });
    const reader = await open(bob, page.id);
    await env.ctx.db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, bob.id));
    await expect.poll(() => reader.events.includes('closed'), { timeout: 10_000 }).toBe(true);
    reader.provider.destroy();
  }, 20_000);
});
