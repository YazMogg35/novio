import { eq } from 'drizzle-orm';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { pageContents } from '@novio/db';
import {
  WHITEBOARD_ELEMENTS,
  WHITEBOARD_FILES,
  type ImportReport,
  type Job,
  type Page,
  type PageSummary,
  type PublicLink,
  type PublicPage,
  type WhiteboardFile,
} from '@novio/shared';
import { EXPORT_JOB, IMPORT_JOB } from '../src/lib/jobs';
import { processJob } from '../src/worker/index';
import { bearer, registerUser, setupTestApp, type TestUser } from './helpers';

const env = setupTestApp();
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

/** A drawing as saved by excalidraw.com: a rectangle with a label, a note and an image. */
const SCENE = {
  type: 'excalidraw',
  version: 2,
  source: 'https://excalidraw.com',
  elements: [
    { id: 'rect', type: 'rectangle', x: 0, y: 0, version: 3, index: 'a0' },
    { id: 'label', type: 'text', x: 10, y: 10, text: 'Ventes 2027', version: 2, index: 'a1' },
    { id: 'note', type: 'text', x: 0, y: 300, text: 'Budget validé', version: 1, index: 'a2' },
    { id: 'old', type: 'text', x: 0, y: 0, text: 'Effacé', isDeleted: true, version: 4 },
    { id: 'pic', type: 'image', x: 400, y: 0, fileId: 'img1', version: 1, index: 'a3' },
  ],
  appState: { viewBackgroundColor: '#ffffff' },
  files: {
    img1: {
      id: 'img1',
      mimeType: 'image/png',
      created: 1,
      dataURL: `data:image/png;base64,${PNG.toString('base64')}`,
    },
  },
};

function multipart(name: string, filename: string, data: Uint8Array) {
  const boundary = '----novio-whiteboard';
  return {
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\n\r\n`,
      ),
      Buffer.from(data),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

const call = (user: TestUser, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
  env.app.inject({ method, url, headers: bearer(user), ...(payload ? { payload } : {}) });

async function importZip(user: TestUser, zip: Uint8Array) {
  const { payload, headers } = multipart('files', 'dessins.zip', zip);
  const res = await env.app.inject({
    method: 'POST',
    url: `/api/workspaces/${user.workspaceId}/imports`,
    payload,
    headers: { ...headers, ...bearer(user) },
  });
  expect(res.statusCode).toBe(202);
  const job = res.json<Job>();
  await processJob(IMPORT_JOB, { jobId: job.id }, env.ctx);
  return (await call(user, 'GET', `/api/jobs/${job.id}`)).json<Job>().result as ImportReport;
}

describe('whiteboards', () => {
  it('creates whiteboards, but never inside a database', async () => {
    const user = await registerUser(env);
    const created = await call(user, 'POST', `/api/workspaces/${user.workspaceId}/pages`, {
      kind: 'whiteboard',
      title: 'Atelier',
      markdown: 'ignoré',
    });
    expect(created.statusCode).toBe(201);
    expect(created.json<Page>()).toMatchObject({ kind: 'whiteboard', title: 'Atelier' });
    // No Markdown content in a whiteboard, nor appended later.
    const appended = await call(user, 'POST', `/api/pages/${created.json<Page>().id}/append`, {
      markdown: 'texte',
    });
    expect(appended.statusCode).toBe(400);

    const db = (
      await call(user, 'POST', `/api/workspaces/${user.workspaceId}/pages`, { kind: 'database' })
    ).json<Page>();
    const inDb = await call(user, 'POST', `/api/workspaces/${user.workspaceId}/pages`, {
      kind: 'whiteboard',
      parentId: db.id,
    });
    expect(inDb.statusCode).toBe(400);
  });

  it('imports an .excalidraw file, indexes its texts, shares and exports it back', async () => {
    const user = await registerUser(env);
    const report = await importZip(
      user,
      zipSync({ 'Dessins/Plan.excalidraw': strToU8(JSON.stringify(SCENE)) }),
    );
    expect(report.errors).toEqual([]);
    expect(report.filesUploaded).toBe(1);
    const all = (await call(user, 'GET', `/api/workspaces/${user.workspaceId}/pages`)).json<
      PageSummary[]
    >();
    const board = all.find((p) => p.title === 'Plan')!;
    const folder = all.find((p) => p.title === 'Dessins')!;
    expect(board).toMatchObject({ kind: 'whiteboard', parentId: folder.id });

    // Texts indexed (search, AI) top to bottom; the image is a file of the page.
    const [content] = await env.ctx.db
      .select()
      .from(pageContents)
      .where(eq(pageContents.pageId, board.id));
    expect(content!.contentText).toBe('Ventes 2027\nBudget validé');
    expect(content!.fileIds).toHaveLength(1);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(content!.ydoc!));
    const image = doc.getMap<WhiteboardFile>(WHITEBOARD_FILES).get('img1')!;
    expect(image).toMatchObject({
      mimeType: 'image/png',
      url: `/api/files/${content!.fileIds![0]}`,
    });

    const search = await call(
      user,
      'GET',
      `/api/workspaces/${user.workspaceId}/search?q=${encodeURIComponent('budget')}`,
    );
    expect(search.json<{ id: string }[]>().map((r) => r.id)).toContain(board.id);
    const markdown = await call(user, 'GET', `/api/pages/${board.id}/markdown`);
    expect(markdown.json<{ markdown: string }>().markdown).toBe('- Ventes 2027\n- Budget validé');

    // Public link: the drawing and its image, read-only.
    const link = (
      await call(user, 'PUT', `/api/pages/${board.id}/public-link`, {})
    ).json<PublicLink>();
    const token = link.url!.split('/s/')[1]!;
    const pub = (
      await env.app.inject({ method: 'GET', url: `/api/public/${token}` })
    ).json<PublicPage>();
    expect(pub.page.kind).toBe('whiteboard');
    const shared = new Y.Doc();
    Y.applyUpdate(shared, Buffer.from(pub.ydoc!, 'base64'));
    expect(shared.getMap(WHITEBOARD_ELEMENTS).get('label')).toMatchObject({ text: 'Ventes 2027' });
    const file = await env.app.inject({
      method: 'GET',
      url: `/api/public/${token}/files/${content!.fileIds![0]}`,
    });
    expect([200, 302]).toContain(file.statusCode);

    // Export: an .excalidraw file next to the folder, with the image embedded again.
    const job = (
      await call(user, 'POST', `/api/pages/${folder.id}/export`, { includeSubpages: true })
    ).json<Job>();
    await processJob(EXPORT_JOB, { jobId: job.id }, env.ctx);
    const download = await call(user, 'GET', `/api/jobs/${job.id}/download`);
    const entries = unzipSync(new Uint8Array(download.rawPayload));
    const exported = JSON.parse(Buffer.from(entries['Dessins/Plan.excalidraw']!).toString()) as {
      type: string;
      elements: { id: string }[];
      files: Record<string, { dataURL: string }>;
    };
    expect(exported.type).toBe('excalidraw');
    expect(exported.elements.map((e) => e.id)).toEqual(['rect', 'label', 'note', 'pic']);
    expect(exported.files.img1!.dataURL).toBe(SCENE.files.img1.dataURL);
  });
});
