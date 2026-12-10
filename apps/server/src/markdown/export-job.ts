import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { zipSync, type Zippable } from 'fflate';
import { Readable } from 'node:stream';
import { posix } from 'node:path';
import { stringify as toYaml } from 'yaml';
import * as Y from 'yjs';
import { databases, files, pageContents, pages, users, workspaces } from '@novio/db';
import {
  cellValue,
  PAGE_FRAGMENT,
  toCsv,
  valueToText,
  type DbProperty,
  type DbValue,
} from '@novio/shared';
import { toRowDto } from '../modules/databases';
import type { AppContext } from '../context';
import { flushPages } from '../lib/events';
import { readStored } from '../lib/file-store';
import { subtreeIds, visibleTo } from '../modules/pages/service';
import { whiteboardFile } from '../collab/whiteboard';
import { getConverter } from './schema';

export interface ExportParams {
  /** Page to export; omitted = whole workspace. */
  pageId?: string;
  includeSubpages?: boolean;
}

export interface ExportResult {
  key: string;
  filename: string;
  size: number;
  pages: number;
  files: number;
}

type Json = Record<string, unknown>;
type Block = Json & { type: string; props?: Json; content?: unknown; children?: Block[] };
type Inline = Json & { type: string };

const FILES_DIR = 'fichiers';

/** File-system friendly name (keeps accents and spaces). */
/** `Board.md` → `Board.excalidraw`. */
const whiteboardPath = (path: string) => path.replace(/\.md$/, '.excalidraw');

export function safeName(title: string): string {
  const name = title
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ') // eslint-disable-line no-control-regex
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 120);
  return name || 'Sans titre';
}

const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

/** Exports pages as a zip of Markdown files (+ attachments). Runs in the worker. */
export async function runExport(
  ctx: AppContext,
  job: { id: string; workspaceId: string; userId: string; params: ExportParams },
  onProgress: (done: number, total: number) => Promise<void>,
): Promise<ExportResult> {
  const { workspaceId, userId, params } = job;
  // Pages to export, restricted to what the user can see.
  let ids: string[];
  if (params.pageId) {
    ids =
      params.includeSubpages === false
        ? [params.pageId]
        : await subtreeIds(ctx.db, params.pageId, sql`p.deleted_at IS NULL`);
  } else {
    ids = (
      await ctx.db
        .select({ id: pages.id })
        .from(pages)
        .where(and(eq(pages.workspaceId, workspaceId), isNull(pages.deletedAt)))
    ).map((p) => p.id);
  }
  const rows = ids.length
    ? await ctx.db
        .select()
        .from(pages)
        .where(and(inArray(pages.id, ids), isNull(pages.deletedAt), visibleTo(userId)))
        .orderBy(pages.position)
    : [];
  if (rows.length === 0) throw new Error('Aucune page à exporter');
  await flushPages(
    ctx.redis,
    rows.map((p) => p.id),
  );

  // Paths: "Titre.md" and its sub-pages in "Titre/" (like Notion), unique among siblings.
  const byId = new Map(rows.map((p) => [p.id, p]));
  const pathOf = new Map<string, string>();
  const used = new Set<string>();
  const assign = (id: string): string => {
    const known = pathOf.get(id);
    if (known) return known;
    const page = byId.get(id)!;
    const parentDir =
      page.parentId && byId.has(page.parentId) ? assign(page.parentId).replace(/\.md$/, '') : '';
    const base = safeName(page.title);
    let path = parentDir ? `${parentDir}/${base}.md` : `${base}.md`;
    for (let n = 2; used.has(path.toLowerCase()); n++)
      path = parentDir ? `${parentDir}/${base} (${n}).md` : `${base} (${n}).md`;
    used.add(path.toLowerCase());
    pathOf.set(id, path);
    return path;
  };
  for (const p of rows) assign(p.id);

  const contents = new Map(
    (
      await ctx.db
        .select()
        .from(pageContents)
        .where(
          inArray(
            pageContents.pageId,
            rows.map((p) => p.id),
          ),
        )
    ).map((c) => [c.pageId, c]),
  );
  const converter = getConverter();
  const zip: Zippable = {};
  const wantedFiles = new Set<string>();
  const filePath = (id: string, name: string) => `${FILES_DIR}/${id.slice(0, 8)}-${safeName(name)}`;
  const fileNames = new Map<string, string>();

  // Attachment names (to build their paths before writing the Markdown).
  const referenced = [
    ...new Set(
      rows.flatMap((p) => [
        ...(contents.get(p.id)?.fileIds ?? []),
        ...(p.coverFileId ? [p.coverFileId] : []),
      ]),
    ),
  ];
  if (referenced.length) {
    for (const f of await ctx.db
      .select()
      .from(files)
      .where(and(inArray(files.id, referenced), eq(files.workspaceId, workspaceId)))) {
      fileNames.set(f.id, filePath(f.id, f.filename));
    }
  }

  // Databases: schema of each exported database, names of the people in "person" values.
  const schemas = new Map<string, DbProperty[]>();
  const dbIds = rows.filter((p) => p.kind === 'database').map((p) => p.id);
  if (dbIds.length) {
    for (const d of await ctx.db.select().from(databases).where(inArray(databases.pageId, dbIds)))
      schemas.set(d.pageId, d.properties as DbProperty[]);
  }
  const people = new Map<string, string>();
  const personIds = rows.flatMap((p) => {
    const props = p.parentId ? schemas.get(p.parentId) : undefined;
    return (props ?? [])
      .filter((prop) => prop.type === 'person')
      .map((prop) => (p.dbValues ?? {})[prop.id])
      .filter((v): v is string => typeof v === 'string');
  });
  if (personIds.length) {
    for (const u of await ctx.db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, [...new Set(personIds)])))
      people.set(u.id, u.name);
  }
  const exportValue = (prop: DbProperty, value: DbValue): string => {
    if (value === null) return '';
    if (prop.type === 'checkbox') return value === true ? 'Oui' : 'Non';
    if (prop.type === 'person' && typeof value === 'string') return people.get(value) ?? '';
    return valueToText(prop, value);
  };

  /** Bytes of an uploaded file of the workspace (images of whiteboards), null when missing. */
  const readFileById = async (id: string) => {
    const [f] = await ctx.db
      .select()
      .from(files)
      .where(and(eq(files.id, id), eq(files.workspaceId, workspaceId)));
    if (!f) return null;
    try {
      return await readStored(ctx, f.storageKey);
    } catch {
      return null;
    }
  };
  const total = rows.length + referenced.length;
  let done = 0;
  for (const page of rows) {
    const path = pathOf.get(page.id)!;
    if (page.kind === 'folder') {
      // A folder is only a directory (kept even when empty).
      const dir = path.replace(/\.md$/, '');
      if (!rows.some((r) => r.parentId === page.id)) zip[dir] = {};
      if (++done % 10 === 0) await onProgress(done, total);
      continue;
    }
    const relative = (target: string) =>
      encodePath(posix.relative(posix.dirname(path), target) || target);
    if (page.kind === 'whiteboard') {
      // Excalidraw file (opens in excalidraw.com, Obsidian…), images embedded.
      const doc = new Y.Doc();
      const ydoc = contents.get(page.id)?.ydoc;
      if (ydoc) Y.applyUpdate(doc, new Uint8Array(ydoc));
      zip[whiteboardPath(path)] = new TextEncoder().encode(
        await whiteboardFile(doc, (id) => readFileById(id), ctx.config.PUBLIC_URL),
      );
      doc.destroy();
      if (++done % 10 === 0) await onProgress(done, total);
      continue;
    }
    let markdown = '';
    const ydoc = contents.get(page.id)?.ydoc;
    if (ydoc) {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, new Uint8Array(ydoc));
      const blocks = converter.yDocToBlocks(doc, PAGE_FRAGMENT) as unknown as Block[];
      doc.destroy();
      const exported = exportBlocks(blocks, {
        pageLink: (id) => {
          const target = byId.get(id);
          if (!pathOf.has(id) || target?.kind === 'folder') return null;
          const file = pathOf.get(id)!;
          return relative(target?.kind === 'whiteboard' ? whiteboardPath(file) : file);
        },
        fileLink: (id) => {
          const target = fileNames.get(id);
          if (!target) return null;
          wantedFiles.add(id);
          return relative(target);
        },
      });
      markdown = await converter.blocksToMarkdownLossy(exported as never);
    }
    const frontmatter: Json = { ...(page.properties ?? {}) };
    const rowSchema =
      page.kind === 'db_row' && page.parentId ? schemas.get(page.parentId) : undefined;
    if (rowSchema) {
      const row = toRowDto(page);
      for (const prop of rowSchema) {
        const text = exportValue(prop, cellValue(row, prop.id, prop));
        if (text) frontmatter[prop.name] = text;
      }
    }
    const dbSchema = schemas.get(page.id);
    if (dbSchema) {
      // Rows and values as CSV next to the page (format of Notion exports).
      const lines = rows
        .filter((r) => r.parentId === page.id && r.kind === 'db_row')
        .map((r) => {
          const row = toRowDto(r);
          return [
            r.title,
            ...dbSchema.map((prop) => exportValue(prop, cellValue(row, prop.id, prop))),
          ];
        });
      zip[path.replace(/\.md$/, '.csv')] = new TextEncoder().encode(
        toCsv([['Nom', ...dbSchema.map((p) => p.name)], ...lines]),
      );
    }
    if (page.icon) frontmatter.icon = page.icon;
    if (page.coverFileId && fileNames.has(page.coverFileId)) {
      wantedFiles.add(page.coverFileId);
      frontmatter.cover = encodePath(
        posix.relative(posix.dirname(path), fileNames.get(page.coverFileId)!),
      );
    }
    const header = Object.keys(frontmatter).length
      ? `---\n${toYaml(frontmatter).trimEnd()}\n---\n\n`
      : '';
    zip[path] = new TextEncoder().encode(
      `${header}# ${page.title || 'Sans titre'}\n\n${markdown.trim()}\n`,
    );
    if (++done % 10 === 0) await onProgress(done, total);
  }

  for (const id of wantedFiles) {
    const [f] = await ctx.db.select().from(files).where(eq(files.id, id));
    if (!f) continue;
    try {
      zip[fileNames.get(id)!] = [new Uint8Array(await readStored(ctx, f.storageKey)), { level: 0 }];
    } catch {
      /* file missing in storage: the link stays, the file is absent */
    }
    if (++done % 10 === 0) await onProgress(done, total);
  }

  const archive = zipSync(zip, { level: 6 });
  const key = `exports/${job.id}.zip`;
  await ctx.storage.put(key, Readable.from(Buffer.from(archive)), 'application/zip');
  await onProgress(total, total);

  let filename: string;
  if (params.pageId) filename = `${safeName(byId.get(params.pageId)?.title ?? 'Export')}.zip`;
  else {
    const [ws] = await ctx.db
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    filename = `${safeName(ws?.name ?? 'Novio')}.zip`;
  }
  return { key, filename, size: archive.length, pages: rows.length, files: wantedFiles.size };
}

/** Rewrites editor-specific content into plain Markdown-friendly blocks. */
export function exportBlocks(
  blocks: Block[],
  links: { pageLink(id: string): string | null; fileLink(id: string): string | null },
): Block[] {
  const inline = (nodes: unknown): unknown => {
    if (!Array.isArray(nodes)) return nodes;
    return (nodes as Inline[]).flatMap((n): Inline[] => {
      if (n.type === 'pageMention') {
        const props = n.props as { pageId: string; title: string };
        const href = links.pageLink(props.pageId);
        const text = { type: 'text', text: props.title || 'Sans titre', styles: {} };
        return href ? [{ type: 'link', href, content: [text] }] : [text];
      }
      if (n.type === 'userMention')
        return [{ type: 'text', text: `@${(n.props as { name: string }).name}`, styles: {} }];
      return [n];
    });
  };
  const content = (c: unknown): unknown => {
    if (Array.isArray(c)) return inline(c);
    if (c && typeof c === 'object' && (c as Json).type === 'tableContent') {
      const table = c as Json & { rows: { cells: unknown[] }[] };
      return {
        ...table,
        rows: table.rows.map((r) => ({
          ...r,
          cells: r.cells.map((cell) =>
            Array.isArray(cell)
              ? inline(cell)
              : cell && typeof cell === 'object'
                ? { ...(cell as Json), content: inline((cell as Json).content) }
                : cell,
          ),
        })),
      };
    }
    return c;
  };
  return blocks.map((source) => {
    // A draw.io diagram is exported as its picture (the PNG still holds the diagram: draw.io
    // opens it again).
    const b =
      source.type === 'drawio'
        ? {
            ...source,
            type: 'image',
            props: {
              url: source.props?.url ?? '',
              // The texts of the diagram describe it (alternative text, or the line shown where
              // the picture cannot be).
              name: [
                (source.props?.caption as string) || 'Schéma draw.io',
                ((source.props?.text as string) ?? '').split('\n').filter(Boolean).join(', '),
              ]
                .filter(Boolean)
                .join(' : '),
              caption: (source.props?.caption as string) ?? '',
            },
          }
        : source;
    const children = b.children?.length ? exportBlocks(b.children, links) : b.children;
    const url = typeof b.props?.url === 'string' ? b.props.url : '';
    const fileMatch = /^\/api\/files\/([0-9a-f-]{36})$/i.exec(url);
    if (fileMatch) {
      const href = links.fileLink(fileMatch[1]!);
      if (b.type === 'image' && href) return { ...b, props: { ...b.props, url: href }, children };
      const name = (b.props?.name as string) || 'fichier';
      return {
        type: 'paragraph',
        content: href
          ? [{ type: 'link', href, content: [{ type: 'text', text: name, styles: {} }] }]
          : [{ type: 'text', text: name, styles: {} }],
        children,
      };
    }
    if (b.type === 'callout') {
      const emoji = (b.props?.emoji as string) || '💡';
      return {
        type: 'quote',
        content: [
          { type: 'text', text: `${emoji} `, styles: {} },
          ...((inline(b.content) as Inline[]) ?? []),
        ],
        children,
      };
    }
    return { ...b, content: content(b.content), children };
  });
}
