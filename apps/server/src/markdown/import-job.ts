import { eq } from 'drizzle-orm';
import { unzipSync } from 'fflate';
import * as Y from 'yjs';
import { databases, pageContents, pages } from '@novio/db';
import {
  csvCellToValue,
  inferProperty,
  PAGE_FRAGMENT,
  csvText,
  parseCsv,
  positionAfter,
  shortId,
  type DbProperty,
  type DbValues,
  type DbView,
} from '@novio/shared';
import { extractContent, extractDocument } from '../collab/extract';
import { whiteboardFromFile } from '../collab/whiteboard';
import type { AppContext } from '../context';
import { isImageMime, mimeFromName, readStored, storeBuffer } from '../lib/file-store';
import { saveProjections } from '../modules/pages/projections';
import { lastPosition } from '../modules/pages/service';
import { ImportResolver, planImport, stripPropertyLines, type ArchiveEntry } from './import-plan';
import { markdownToBlocks, splitFrontmatter } from './markdown-import';
import { getConverter } from './schema';

export interface ImportParams {
  sources: { key: string; name: string }[];
  parentId: string | null;
  visibility: 'private' | 'workspace';
}

export interface ImportReport {
  pagesCreated: number;
  filesUploaded: number;
  rootPages: { id: string; title: string }[];
  warnings: { file: string; message: string }[];
  errors: { file: string; message: string }[];
  skipped: { path: string; reason: string }[];
}

const MAX_ENTRIES = 10_000;
const MAX_UNCOMPRESSED = 512 * 1024 * 1024;
const MAX_LIST = 300;

interface ImportedDatabase {
  pageId: string;
  headers: string[];
  properties: DbProperty[];
  /** CSV lines by lower-cased title, waiting for the matching row page. */
  pending: Map<string, { title: string; values: DbValues }[]>;
}

/** Columns of a CSV export → database properties (the first column is the row title). */
export function databaseFromCsv(text: string): {
  headers: string[];
  properties: DbProperty[];
  views: DbView[];
  lines: { title: string; values: DbValues }[];
} {
  const [header = [], ...data] = parseCsv(text).map((row) => row.map(csvText));
  const headers = header.map((h, i) => h.trim() || `Colonne ${i + 1}`);
  const properties = headers.slice(1).map((name, i) =>
    inferProperty(
      name.slice(0, 100),
      data.map((line) => line[i + 1] ?? ''),
    ),
  );
  const lines = data.map((line) => {
    const values: DbValues = {};
    properties.forEach((prop, i) => {
      const value = csvCellToValue(prop, line[i + 1] ?? '');
      if (value !== null && !(Array.isArray(value) && value.length === 0)) values[prop.id] = value;
    });
    return { title: (line[0] ?? '').trim().slice(0, 500), values };
  });
  const views: DbView[] = [
    { id: shortId(), name: 'Tableau', type: 'table', filters: [], sorts: [], hiddenProperties: [] },
  ];
  const status = properties.find((p) => p.type === 'select');
  if (status) {
    views.push({
      id: shortId(),
      name: 'Kanban',
      type: 'board',
      groupBy: status.id,
      filters: [],
      sorts: [],
      hiddenProperties: [],
    });
  }
  return { headers, properties, views, lines };
}

/** Reads the uploaded sources into archive entries (zip contents or loose Markdown files). */
async function readSources(
  ctx: AppContext,
  sources: ImportParams['sources'],
  report: ImportReport,
): Promise<ArchiveEntry[]> {
  const entries: ArchiveEntry[] = [];
  let total = 0;
  for (const source of sources) {
    const data = await readStored(ctx, source.key);
    if (/\.zip$/i.test(source.name)) {
      let count = 0;
      const unzipped = unzipSync(data, {
        filter: (file) => {
          count++;
          total += file.originalSize;
          if (count > MAX_ENTRIES)
            throw new Error(`Archive trop volumineuse (plus de ${MAX_ENTRIES} fichiers)`);
          if (total > MAX_UNCOMPRESSED)
            throw new Error('Archive trop volumineuse une fois décompressée (512 Mo maximum)');
          return true;
        },
      });
      for (const [path, content] of Object.entries(unzipped)) entries.push({ path, data: content });
    } else if (/\.(md|markdown)$/i.test(source.name)) {
      entries.push({ path: source.name, data });
    } else {
      report.skipped.push({
        path: source.name,
        reason: 'Format non pris en charge (attendu : .md, .markdown ou .zip)',
      });
    }
  }
  return entries;
}

/** Imports Markdown files / archives as pages. Runs in the worker. */
export async function runImport(
  ctx: AppContext,
  job: { id: string; workspaceId: string; userId: string; params: ImportParams },
  onProgress: (done: number, total: number) => Promise<void>,
): Promise<ImportReport> {
  const report: ImportReport = {
    pagesCreated: 0,
    filesUploaded: 0,
    rootPages: [],
    warnings: [],
    errors: [],
    skipped: [],
  };
  const push = (list: { file: string; message: string }[], file: string, message: string) => {
    if (list.length < MAX_LIST) list.push({ file, message });
  };

  const entries = await readSources(ctx, job.params.sources, report);
  const plan = planImport(entries);
  report.skipped.push(...plan.skipped);
  const resolver = new ImportResolver(plan);
  const decoder = new TextDecoder();
  const total = plan.pages.length * 2;
  await onProgress(0, total);

  // Placement: under the chosen page (inheriting its visibility) or at the root of a section.
  const { workspaceId, userId } = job;
  let visibility = job.params.visibility;
  let ownerId: string | null = visibility === 'private' ? userId : null;
  if (job.params.parentId) {
    const [parent] = await ctx.db.select().from(pages).where(eq(pages.id, job.params.parentId));
    if (!parent || parent.deletedAt) throw new Error('Page de destination introuvable');
    visibility = parent.visibility;
    ownerId = parent.ownerId;
  }

  // Pass 1: frontmatter + page creation (ids are needed to resolve links between files).
  const sources = new Map<string, { body: string; properties: Record<string, unknown> | null }>();
  const created = new Map<string, { id: string; title: string }>();
  const imported = new Map<string, ImportedDatabase>();
  const lastChild = new Map<string | null, string | null>();
  let done = 0;
  for (const planned of plan.pages) {
    let title = planned.title;
    let icon: string | null = null;
    let properties: Record<string, unknown> | null = null;
    if (planned.markdownPath) {
      const { data, body } = splitFrontmatter(
        decoder.decode(plan.markdown.get(planned.markdownPath)),
      );
      if (data) {
        const { title: fmTitle, icon: fmIcon, emoji, ...rest } = data;
        if (typeof fmTitle === 'string' && fmTitle.trim()) title = fmTitle.trim().slice(0, 500);
        const candidate =
          typeof fmIcon === 'string' ? fmIcon : typeof emoji === 'string' ? emoji : null;
        if (candidate && [...candidate.trim()].length <= 4) icon = candidate.trim();
        properties = Object.keys(rest).length ? rest : null;
      }
      sources.set(planned.markdownPath, { body, properties });
    }
    const database = planned.parentKey ? imported.get(planned.parentKey) : undefined;
    let dbValues: DbValues | null = null;
    if (planned.kind === 'db_row' && database) {
      // Values come from the CSV: drop the duplicates kept in the document / frontmatter.
      const queue = database.pending.get(title.toLowerCase());
      dbValues = queue?.shift()?.values ?? {};
      const headers = new Set(database.headers.map((h) => h.toLowerCase()));
      if (properties) {
        properties = Object.fromEntries(
          Object.entries(properties).filter(([k]) => !headers.has(k.toLowerCase())),
        );
        if (Object.keys(properties).length === 0) properties = null;
      }
      const source = sources.get(planned.markdownPath!);
      if (source) source.body = stripPropertyLines(source.body, database.headers);
    }
    const parentId = planned.parentKey ? created.get(planned.parentKey)!.id : job.params.parentId;
    const siblingsKey = planned.parentKey ?? null;
    let previous = lastChild.get(siblingsKey);
    if (previous === undefined)
      previous = await lastPosition(ctx.db, workspaceId, parentId, userId);
    const position = positionAfter(previous);
    lastChild.set(siblingsKey, position);
    const [page] = await ctx.db
      .insert(pages)
      .values({
        workspaceId,
        parentId,
        position,
        title,
        icon,
        properties,
        kind:
          planned.kind === 'database' || planned.kind === 'whiteboard'
            ? planned.kind
            : dbValues
              ? 'db_row'
              : planned.markdownPath
                ? 'page'
                : 'folder',
        dbValues,
        visibility,
        ownerId,
        createdBy: userId,
        lastEditedBy: userId,
      })
      .returning({ id: pages.id });
    await ctx.db.insert(pageContents).values({ pageId: page!.id, fileIds: [] });
    if (planned.kind === 'database') {
      const parsed = databaseFromCsv(
        planned.csvPath ? decoder.decode(plan.csv.get(planned.csvPath)) : '',
      );
      await ctx.db
        .insert(databases)
        .values({ pageId: page!.id, properties: parsed.properties, views: parsed.views });
      const pending = new Map<string, { title: string; values: DbValues }[]>();
      for (const line of parsed.lines) {
        const key = line.title.toLowerCase();
        pending.set(key, [...(pending.get(key) ?? []), line]);
      }
      imported.set(planned.key, {
        pageId: page!.id,
        headers: parsed.headers,
        properties: parsed.properties,
        pending,
      });
    }
    created.set(planned.key, { id: page!.id, title });
    if (!planned.parentKey) report.rootPages.push({ id: page!.id, title });
    report.pagesCreated++;
    if (++done % 10 === 0) await onProgress(done, total);
  }

  // CSV lines without their own Markdown file: rows without content.
  for (const database of imported.values()) {
    let previous = await lastPosition(ctx.db, workspaceId, database.pageId, userId);
    for (const line of [...database.pending.values()].flat()) {
      previous = positionAfter(previous);
      const [row] = await ctx.db
        .insert(pages)
        .values({
          workspaceId,
          parentId: database.pageId,
          position: previous,
          kind: 'db_row',
          title: line.title,
          dbValues: line.values,
          visibility,
          ownerId,
          createdBy: userId,
          lastEditedBy: userId,
        })
        .returning({ id: pages.id });
      await ctx.db.insert(pageContents).values({ pageId: row!.id, fileIds: [] });
      report.pagesCreated++;
    }
  }

  // Pass 2: contents.
  const uploads = new Map<string, Promise<{ id: string; name: string; isImage: boolean }>>();
  const converter = getConverter();
  for (const planned of plan.pages) {
    done++;
    if (planned.whiteboardPath) {
      const page = created.get(planned.key)!;
      try {
        const doc = await whiteboardFromFile(
          decoder.decode(plan.whiteboards.get(planned.whiteboardPath)),
          async (data, name) => {
            const row = await storeBuffer(ctx, {
              workspaceId,
              pageId: page.id,
              uploaderId: userId,
              filename: name,
              data,
            });
            report.filesUploaded++;
            return row.id;
          },
        );
        await saveProjections(
          ctx.db,
          { id: page.id, workspaceId },
          extractDocument(doc),
          Buffer.from(Y.encodeStateAsUpdate(doc)),
        );
        doc.destroy();
      } catch (err) {
        push(report.errors, planned.whiteboardPath, (err as Error).message || 'Dessin illisible');
      }
      continue;
    }
    if (!planned.markdownPath) continue;
    const page = created.get(planned.key)!;
    const source = sources.get(planned.markdownPath)!;
    try {
      const blocks = await markdownToBlocks(source.body, page.title, {
        from: planned.markdownPath,
        resolver,
        page: (key) => created.get(key),
        upload: (path) => {
          let pending = uploads.get(path);
          if (!pending) {
            const name = path.slice(path.lastIndexOf('/') + 1);
            pending = storeBuffer(ctx, {
              workspaceId,
              pageId: page.id,
              uploaderId: userId,
              filename: name,
              data: plan.assets.get(path)!,
            }).then((row) => {
              report.filesUploaded++;
              return { id: row.id, name, isImage: isImageMime(mimeFromName(name)) };
            });
            uploads.set(path, pending);
          }
          return pending;
        },
        warn: (message) => push(report.warnings, planned.markdownPath!, message),
      });
      const doc = converter.blocksToYDoc(blocks as never, PAGE_FRAGMENT);
      await saveProjections(
        ctx.db,
        { id: page.id, workspaceId },
        extractContent(doc.getXmlFragment(PAGE_FRAGMENT)),
        Buffer.from(Y.encodeStateAsUpdate(doc)),
      );
      doc.destroy();
    } catch (err) {
      push(report.errors, planned.markdownPath, (err as Error).message || 'Conversion impossible');
    }
    if (done % 10 === 0) await onProgress(done, total);
  }
  await onProgress(total, total);
  return report;
}
