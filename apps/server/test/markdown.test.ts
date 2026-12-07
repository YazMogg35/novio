import { eq } from 'drizzle-orm';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { files, pageContents, pageLinks, pages } from '@novio/db';
import {
  PAGE_FRAGMENT,
  type Database,
  type DbRow,
  type ImportReport,
  type Job,
  type Page,
  type PageSummary,
} from '@novio/shared';
import { EXPORT_JOB, IMPORT_JOB } from '../src/lib/jobs';
import { processJob } from '../src/worker/index';
import { bearer, registerUser, setupTestApp, type TestUser } from './helpers';

const env = setupTestApp();
const PNG = Uint8Array.from(
  Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex'),
);
const NOTION_ID = '0123456789abcdef0123456789abcdef';

function multipart(parts: { name: string; filename?: string; data: Uint8Array | string }[]) {
  const boundary = '----novio-import';
  const chunks: Buffer[] = [];
  for (const p of parts) {
    const disposition = p.filename
      ? `form-data; name="${p.name}"; filename="${p.filename}"`
      : `form-data; name="${p.name}"`;
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: ${disposition}\r\n\r\n`),
      Buffer.from(p.data),
      Buffer.from('\r\n'),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

async function importFiles(user: TestUser, parts: Parameters<typeof multipart>[0]) {
  const { payload, headers } = multipart(parts);
  const res = await env.app.inject({
    method: 'POST',
    url: `/api/workspaces/${user.workspaceId}/imports`,
    payload,
    headers: { ...headers, ...bearer(user) },
  });
  expect(res.statusCode).toBe(202);
  const job = res.json<Job>();
  await processJob(IMPORT_JOB, { jobId: job.id }, env.ctx);
  return (
    await env.app.inject({ method: 'GET', url: `/api/jobs/${job.id}`, headers: bearer(user) })
  ).json<Job>();
}

const listPages = async (user: TestUser) =>
  (
    await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${user.workspaceId}/pages`,
      headers: bearer(user),
    })
  ).json<PageSummary[]>();
const docOf = async (pageId: string) => {
  const [row] = await env.ctx.db.select().from(pageContents).where(eq(pageContents.pageId, pageId));
  const doc = new Y.Doc();
  if (row?.ydoc) Y.applyUpdate(doc, new Uint8Array(row.ydoc));
  return { row: row!, xml: doc.getXmlFragment(PAGE_FRAGMENT).toString() };
};

describe('Markdown import', () => {
  it('imports an Obsidian vault and a Notion export with links, images and frontmatter', async () => {
    const user = await registerUser(env);
    const vault = zipSync({
      'Vault/Accueil.md': strToU8(
        [
          '---',
          'title: Bienvenue',
          'icon: 🏠',
          'tags: [perso, notes]',
          'created: 2024-03-01',
          '---',
          '# Mon coffre',
          '',
          'Voir [[Projet Novio|le projet]] et [[Note absente]].',
          '',
          '![[photo.png]]',
          '',
          '[Le contrat](pieces/contrat.pdf)',
          '',
          '```',
          '[[pas un lien]]',
          '```',
        ].join('\n'),
      ),
      'Vault/Projets/Projet Novio.md': strToU8(
        '# Projet Novio\n\nRetour à l’[accueil](../Accueil.md).\n\n![schéma](../img/schema.png)',
      ),
      'Vault/img/schema.png': PNG,
      'Vault/attachments/photo.png': PNG,
      'Vault/pieces/contrat.pdf': strToU8('%PDF-1.4 test'),
      'Vault/.obsidian/workspace.json': strToU8('{}'),
    });
    const job = await importFiles(user, [
      { name: 'files', filename: 'vault.zip', data: vault },
      {
        name: 'files',
        filename: `Compte rendu ${NOTION_ID}.md`,
        data: `# Compte rendu\n\nTexte **important**.`,
      },
    ]);
    expect(job.status).toBe('done');
    const report = job.result as ImportReport;
    expect(report).toMatchObject({ pagesCreated: 5, filesUploaded: 3, errors: [] });
    expect(report.warnings.map((w) => w.message)).toEqual([
      expect.stringContaining('Note absente'),
    ]);
    expect(report.rootPages.map((p) => p.title).sort()).toEqual(['Compte rendu', 'Vault']);

    const all = await listPages(user);
    const byTitle = (t: string) => all.find((p) => p.title === t)!;
    // Hierarchy: Vault > (Bienvenue, Projets > Projet Novio); Notion id stripped from the loose file.
    expect(byTitle('Bienvenue').parentId).toBe(byTitle('Vault').id);
    expect(byTitle('Projet Novio').parentId).toBe(byTitle('Projets').id);
    expect(byTitle('Bienvenue').icon).toBe('🏠');

    const accueil = (
      await env.app.inject({
        method: 'GET',
        url: `/api/pages/${byTitle('Bienvenue').id}`,
        headers: bearer(user),
      })
    ).json<Page>();
    expect(accueil.properties).toEqual({ tags: ['perso', 'notes'], created: '2024-03-01' });

    const { row, xml } = await docOf(byTitle('Bienvenue').id);
    expect(row.contentText).toContain('Mon coffre'); // H1 kept: it differs from the frontmatter title
    expect(row.contentText).toContain('[[pas un lien]]'); // code blocks untouched
    expect(xml.toLowerCase()).toContain('<pagemention');
    expect(row.fileIds).toHaveLength(2); // embedded photo + PDF file block
    const links = await env.ctx.db
      .select()
      .from(pageLinks)
      .where(eq(pageLinks.sourcePageId, byTitle('Bienvenue').id));
    expect(links.map((l) => l.targetPageId)).toEqual([byTitle('Projet Novio').id]);

    const projet = await docOf(byTitle('Projet Novio').id);
    expect(projet.row.contentText).not.toContain('Projet Novio'); // duplicate H1 removed
    expect(projet.row.contentText).toContain('Bienvenue'); // relative link → page mention
    expect(projet.row.fileIds).toHaveLength(1);

    const notion = await docOf(byTitle('Compte rendu').id);
    expect(notion.row.contentText).toBe('Texte important.');
    const stored = await env.ctx.db
      .select()
      .from(files)
      .where(eq(files.workspaceId, user.workspaceId));
    expect(stored.map((f) => f.filename).sort()).toEqual([
      'contrat.pdf',
      'photo.png',
      'schema.png',
    ]);
  });

  it('imports under a page, reports bad inputs and refuses unsafe archives', async () => {
    const user = await registerUser(env);
    const parent = (
      await env.app.inject({
        method: 'POST',
        url: `/api/workspaces/${user.workspaceId}/pages`,
        headers: bearer(user),
        payload: { title: 'Dossier' },
      })
    ).json<Page>();
    const zip = zipSync({ '../evil.md': strToU8('# x'), 'ok.md': strToU8('Bonjour') });
    const job = await importFiles(user, [
      { name: 'parentId', data: parent.id },
      { name: 'files', filename: 'a.zip', data: zip },
      { name: 'files', filename: 'image.png', data: PNG },
    ]);
    const report = job.result as ImportReport;
    expect(report.pagesCreated).toBe(1);
    expect(report.skipped.map((s) => s.path)).toEqual(['image.png']);
    const [created] = await env.ctx.db.select().from(pages).where(eq(pages.parentId, parent.id));
    expect(created!.title).toBe('ok');
  });
});

describe('Markdown export', () => {
  it('exports a page tree with relative links and attachments, and re-imports it', async () => {
    const user = await registerUser(env);
    const zip = zipSync({
      'Guide/Guide.md': strToU8(
        '---\nauteur: Alice\n---\nIntro avec [[Chapitre 1]].\n\n![](img/a.png)',
      ),
      'Guide/Chapitre 1.md': strToU8('Contenu du chapitre, retour au [[Guide]].'),
      'Guide/img/a.png': PNG,
    });
    const imported = await importFiles(user, [{ name: 'files', filename: 'guide.zip', data: zip }]);
    const guideId = (imported.result as ImportReport).rootPages[0]!.id;

    const res = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${guideId}/export`,
      headers: bearer(user),
      payload: { includeSubpages: true },
    });
    const exportJob = res.json<Job>();
    await processJob(EXPORT_JOB, { jobId: exportJob.id }, env.ctx);
    const done = (
      await env.app.inject({
        method: 'GET',
        url: `/api/jobs/${exportJob.id}`,
        headers: bearer(user),
      })
    ).json<Job>();
    expect(done).toMatchObject({
      status: 'done',
      result: { filename: 'Guide.zip', pages: 2, files: 1 },
    });
    expect(JSON.stringify(done.result)).not.toContain('exports/'); // storage key stays internal

    const download = await env.app.inject({
      method: 'GET',
      url: `/api/jobs/${exportJob.id}/download`,
      headers: bearer(user),
    });
    expect(download.headers['content-type']).toBe('application/zip');
    const entries = unzipSync(new Uint8Array(download.rawPayload));
    const names = Object.keys(entries).sort();
    expect(names).toEqual([
      'Guide.md',
      'Guide/Chapitre 1.md',
      expect.stringMatching(/^fichiers\/[0-9a-f]{8}-a\.png$/),
    ]);
    const guide = new TextDecoder().decode(entries['Guide.md']);
    expect(guide).toMatch(/^---\nauteur: Alice\n---\n\n# Guide/);
    expect(guide).toContain('[Chapitre 1](Guide/Chapitre%201.md)');
    expect(guide).toMatch(/!\[.*\]\(fichiers\/[0-9a-f]{8}-a\.png\)/);
    const chapter = new TextDecoder().decode(entries['Guide/Chapitre 1.md']);
    expect(chapter).toContain('[Guide](../Guide.md)');

    // Round trip: the export can be imported again with the same structure.
    const again = await importFiles(user, [
      { name: 'files', filename: 'Guide.zip', data: new Uint8Array(download.rawPayload) },
    ]);
    expect(again.result as ImportReport).toMatchObject({
      pagesCreated: 2,
      filesUploaded: 1,
      errors: [],
      warnings: [],
    });

    // Other users cannot read the job.
    const other = await registerUser(env).catch(() => null);
    if (other) {
      const denied = await env.app.inject({
        method: 'GET',
        url: `/api/jobs/${exportJob.id}`,
        headers: bearer(other),
      });
      expect(denied.statusCode).toBe(404);
    }
  });
});

describe('databases in Markdown import / export', () => {
  it('imports a Notion database (CSV + row pages), exports it as CSV and re-imports it', async () => {
    const user = await registerUser(env);
    const id = NOTION_ID;
    const csv =
      'Name,Status,Points,Done,Due\n' +
      'Écrire le plan,En cours,3,Yes,"March 5, 2024"\n' +
      'Relire,À faire,1,No,2024-03-08\n' +
      'Publier,À faire,,No,\n';
    const zip = zipSync({
      [`Export-9/Tâches ${id}.csv`]: strToU8(csv.replace('Publier,À faire,,No,\n', '')),
      [`Export-9/Tâches ${id}_all.csv`]: strToU8(csv),
      [`Export-9/Tâches ${id}/Écrire le plan ${id}.md`]: strToU8(
        '# Écrire le plan\n\nStatus: En cours\nPoints: 3\n\nLe contenu de la tâche.',
      ),
    });
    const job = await importFiles(user, [{ name: 'files', filename: 'notion.zip', data: zip }]);
    const report = job.result as ImportReport;
    expect(report.errors).toEqual([]);
    expect(report.pagesCreated).toBe(4); // the database and its 3 rows

    const dbId = report.rootPages[0]!.id;
    const schema = (
      await env.app.inject({ method: 'GET', url: `/api/databases/${dbId}`, headers: bearer(user) })
    ).json<Database>();
    expect(schema.properties.map((p) => [p.name, p.type])).toEqual([
      ['Status', 'select'],
      ['Points', 'number'],
      ['Done', 'checkbox'],
      ['Due', 'date'],
    ]);
    expect(schema.views.map((v) => v.type)).toEqual(['table', 'board']);
    const rows = (
      await env.app.inject({
        method: 'GET',
        url: `/api/databases/${dbId}/rows`,
        headers: bearer(user),
      })
    ).json<DbRow[]>();
    const [status, points, done, due] = schema.properties;
    const plan = rows.find((r) => r.title === 'Écrire le plan')!;
    expect(plan.values[status!.id]).toBe(status!.options!.find((o) => o.name === 'En cours')!.id);
    expect(plan.values[points!.id]).toBe(3);
    expect(plan.values[done!.id]).toBe(true);
    expect(plan.values[due!.id]).toBe('2024-03-05');
    expect(rows.map((r) => r.title).sort()).toEqual(['Publier', 'Relire', 'Écrire le plan']);
    // Property lines are removed from the row document.
    const { xml } = await docOf(plan.id);
    expect(xml).toContain('Le contenu de la tâche.');
    expect(xml).not.toContain('Status: En cours');

    // Export: CSV next to the database page, values in the rows' frontmatter.
    const res = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${dbId}/export`,
      headers: bearer(user),
      payload: { includeSubpages: true },
    });
    const exportJob = res.json<Job>();
    await processJob(EXPORT_JOB, { jobId: exportJob.id }, env.ctx);
    const download = await env.app.inject({
      method: 'GET',
      url: `/api/jobs/${exportJob.id}/download`,
      headers: bearer(user),
    });
    const entries = unzipSync(new Uint8Array(download.rawPayload));
    const exportedCsv = new TextDecoder().decode(entries['Tâches.csv']);
    expect(exportedCsv).toContain('Nom,Status,Points,Done,Due');
    expect(exportedCsv).toContain('Écrire le plan,En cours,3,Oui,2024-03-05');
    expect(new TextDecoder().decode(entries['Tâches/Écrire le plan.md'])).toContain(
      'Status: En cours',
    );

    const again = await importFiles(user, [
      { name: 'files', filename: 'Tâches.zip', data: new Uint8Array(download.rawPayload) },
    ]);
    const second = again.result as ImportReport;
    expect(second).toMatchObject({ pagesCreated: 4, errors: [] });
    const rows2 = (
      await env.app.inject({
        method: 'GET',
        url: `/api/databases/${second.rootPages[0]!.id}/rows`,
        headers: bearer(user),
      })
    ).json<DbRow[]>();
    expect(rows2).toHaveLength(3);
    const page2 = (
      await env.app.inject({
        method: 'GET',
        url: `/api/pages/${rows2[0]!.id}`,
        headers: bearer(user),
      })
    ).json<Page>();
    expect(page2.properties).toBeNull(); // values are database values, not frontmatter
  });
});

describe('folders', () => {
  it('creates folders, exports them as directories and re-imports them as folders', async () => {
    const user = await registerUser(env);
    const create = async (body: Record<string, unknown>) => {
      const res = await env.app.inject({
        method: 'POST',
        url: `/api/workspaces/${user.workspaceId}/pages`,
        headers: bearer(user),
        payload: body,
      });
      return { status: res.statusCode, page: res.json<Page>() };
    };
    const folder = (await create({ title: 'Recettes', kind: 'folder' })).page;
    expect(folder.kind).toBe('folder');
    await create({ title: 'Tarte', parentId: folder.id });
    await create({ title: 'Desserts', parentId: folder.id, kind: 'folder' });
    const db = (await create({ title: 'Courses', kind: 'database' })).page;
    expect((await create({ title: 'X', parentId: db.id, kind: 'folder' })).status).toBe(400);

    const res = await env.app.inject({
      method: 'POST',
      url: `/api/pages/${folder.id}/export`,
      headers: bearer(user),
      payload: { includeSubpages: true },
    });
    const exportJob = res.json<Job>();
    await processJob(EXPORT_JOB, { jobId: exportJob.id }, env.ctx);
    const download = await env.app.inject({
      method: 'GET',
      url: `/api/jobs/${exportJob.id}/download`,
      headers: bearer(user),
    });
    const entries = unzipSync(new Uint8Array(download.rawPayload));
    expect(Object.keys(entries).sort()).toEqual(['Recettes/Desserts/', 'Recettes/Tarte.md']);

    const again = await importFiles(user, [
      { name: 'files', filename: 'Recettes.zip', data: new Uint8Array(download.rawPayload) },
    ]);
    const report = again.result as ImportReport;
    expect(report).toMatchObject({ pagesCreated: 3, errors: [] });
    const all = await listPages(user);
    const root = all.find((p) => p.id === report.rootPages[0]!.id)!;
    expect(root.kind).toBe('folder');
    const children = all.filter((p) => p.parentId === root.id).map((p) => [p.title, p.kind]);
    expect(children.sort()).toEqual([
      ['Desserts', 'folder'],
      ['Tarte', 'page'],
    ]);
  });
});
