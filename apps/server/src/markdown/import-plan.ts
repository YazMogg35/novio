/*
 * Turns the files of an import (loose .md files or a .zip: Obsidian vault, Notion export…) into a
 * plan: which pages to create, in which hierarchy, and how to resolve links and attachments.
 * Pure functions, no I/O.
 */

export interface ArchiveEntry {
  path: string;
  data: Uint8Array;
}

export interface PlannedPage {
  /** Markdown file path, or `dir/` for a folder without its own note. */
  key: string;
  title: string;
  parentKey: string | null;
  /** Markdown source (absent for folder pages). */
  markdownPath: string | null;
  /** Database (Notion CSV export, or a Novio export: CSV next to the page) and its rows. */
  kind?: 'database' | 'db_row' | 'whiteboard';
  /** Excalidraw scene of a whiteboard (`.excalidraw` file). */
  whiteboardPath?: string;
  /** Rows and columns of a database. */
  csvPath?: string;
}

export interface ImportPlan {
  pages: PlannedPage[];
  markdown: Map<string, Uint8Array>;
  csv: Map<string, Uint8Array>;
  whiteboards: Map<string, Uint8Array>;
  assets: Map<string, Uint8Array>;
  skipped: { path: string; reason: string }[];
}

const MARKDOWN = /\.(md|markdown)$/i;
const EXCALIDRAW = /\.excalidraw$/i;
const NOTION_ID = /\s+[0-9a-f]{32}$/i;
const IGNORED = /(^|\/)(__MACOSX|\.DS_Store|\.obsidian|\.trash|\.git|Thumbs\.db)(\/|$)/i;

export const stripExtension = (name: string) => name.replace(/\.[^./]+$/, '');
/** "Réunion 1a2b…(32 hex)" (Notion export) → "Réunion". */
export const stripNotionId = (name: string) => name.replace(NOTION_ID, '').trim();
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const dirname = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** Normalizes an archive path; returns null for unsafe or irrelevant entries. */
export function normalizePath(raw: string): string | null {
  const parts: string[] = [];
  for (const part of raw.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') return null; // never escape the archive
    parts.push(part);
  }
  const path = parts.join('/');
  if (!path || IGNORED.test(path)) return null;
  return path;
}

/** Resolves `href` relative to the Markdown file `from` (URL-decoded, without #anchor / ?query). */
export function resolveRelative(from: string, href: string): string | null {
  let target = href.split('#')[0]!.split('?')[0]!;
  if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) return null; // absolute URL
  try {
    target = decodeURIComponent(target);
  } catch {
    /* keep as is */
  }
  const joined = target.startsWith('/') ? target : `${dirname(from)}/${target}`;
  // Resolve "..": allowed inside the archive, never above its root.
  const parts: string[] = [];
  for (const part of joined.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!parts.pop()) return null;
    } else parts.push(part);
  }
  return normalizePath(parts.join('/'));
}

export function planImport(entries: ArchiveEntry[]): ImportPlan {
  const skipped: ImportPlan['skipped'] = [];
  // Directory entries (empty folders of a Novio export) are kept as folders.
  let emptyDirs = entries
    .filter((e) => e.path.endsWith('/'))
    .map((e) => normalizePath(e.path))
    .filter((p): p is string => p !== null);
  let files = entries
    .filter((e) => !e.path.endsWith('/'))
    .map((e) => ({ ...e, path: normalizePath(e.path) }))
    .filter((e): e is ArchiveEntry => e.path !== null);

  // Notion wraps its exports in an "Export-<uuid>" folder: not a page.
  const firstSegments = new Set(files.map((f) => f.path.split('/')[0]));
  if (firstSegments.size === 1 && files.every((f) => f.path.includes('/'))) {
    const [top] = [...firstSegments];
    if (/^Export-[0-9a-f-]+$/i.test(top!)) {
      files = files.map((f) => ({ ...f, path: f.path.slice(top!.length + 1) }));
      emptyDirs = emptyDirs.map((d) => d.slice(top!.length + 1)).filter(Boolean);
    }
  }

  const markdown = new Map<string, Uint8Array>();
  const csv = new Map<string, Uint8Array>();
  const assets = new Map<string, Uint8Array>();
  const whiteboards = new Map<string, Uint8Array>();
  for (const f of files) {
    if (MARKDOWN.test(f.path)) markdown.set(f.path, f.data);
    else if (/\.csv$/i.test(f.path)) csv.set(f.path, f.data);
    else if (EXCALIDRAW.test(f.path)) whiteboards.set(f.path, f.data);
    else assets.set(f.path, f.data);
  }
  // Notion exports "Base abc.csv" (current view) and "Base abc_all.csv" (every row): keep the latter.
  for (const path of [...csv.keys()]) {
    if (/_all\.csv$/i.test(path) && csv.has(path.replace(/_all\.csv$/i, '.csv'))) {
      csv.delete(path.replace(/_all\.csv$/i, '.csv'));
    }
  }
  const csvName = (path: string) =>
    stripNotionId(stripExtension(basename(path)).replace(/_all$/i, ''));

  const mdByDirAndName = new Map<string, string>(); // "dir|stripped name" → md path
  for (const path of markdown.keys()) {
    mdByDirAndName.set(`${dirname(path)}|${stripNotionId(stripExtension(basename(path)))}`, path);
  }
  // Databases: a CSV, merged with the Markdown page of the same name when there is one (Novio export).
  const databaseKeys = new Set<string>();
  const csvOfPage = new Map<string, string>();
  for (const path of csv.keys()) {
    const id = `${dirname(path)}|${csvName(path)}`;
    const page = mdByDirAndName.get(id);
    if (page) {
      csvOfPage.set(page, path);
      databaseKeys.add(page);
    } else {
      mdByDirAndName.set(id, path);
      databaseKeys.add(path);
    }
  }

  const pages = new Map<string, PlannedPage>();
  /** Page holding the contents of `dir` (null = import root). */
  const containerOf = (dir: string): string | null => {
    if (dir === '') return null;
    const name = stripNotionId(basename(dir));
    const parentDir = dirname(dir);
    // Notion: "Page abc.md" next to the "Page abc/" folder. Obsidian "folder note": "Dir/Dir.md".
    const sibling = mdByDirAndName.get(`${parentDir}|${name}`);
    if (sibling) return sibling;
    const inner = mdByDirAndName.get(`${dir}|${name}`);
    if (inner) return inner;
    const key = `${dir}/`;
    if (!pages.has(key)) {
      pages.set(key, { key, title: name, parentKey: containerOf(parentDir), markdownPath: null });
    }
    return key;
  };

  for (const path of [...markdown.keys(), ...[...csv.keys()].filter((p) => databaseKeys.has(p))]) {
    const isCsv = !MARKDOWN.test(path);
    const dir = dirname(path);
    const title = isCsv ? csvName(path) : stripNotionId(stripExtension(basename(path)));
    const own = containerOf(dir);
    // A folder note is the container of its own folder: attach it to the parent folder instead.
    const parentKey = own === path ? containerOf(dirname(dir)) : own;
    const planned: PlannedPage = { key: path, title, parentKey, markdownPath: isCsv ? null : path };
    if (databaseKeys.has(path)) {
      planned.kind = 'database';
      planned.csvPath = isCsv ? path : csvOfPage.get(path);
    }
    pages.set(path, planned);
  }
  // Excalidraw drawings (Novio export, excalidraw.com): whiteboards.
  for (const path of whiteboards.keys()) {
    pages.set(path, {
      key: path,
      title: stripExtension(basename(path)),
      parentKey: containerOf(dirname(path)),
      markdownPath: null,
      kind: 'whiteboard',
      whiteboardPath: path,
    });
  }
  for (const dir of emptyDirs) containerOf(dir);
  // Pages inside a database folder are its rows.
  for (const page of pages.values()) {
    if (page.parentKey && databaseKeys.has(page.parentKey) && page.markdownPath)
      page.kind = 'db_row';
  }

  // Parents first, siblings in natural order.
  const depth = (p: PlannedPage): number => (p.parentKey ? 1 + depth(pages.get(p.parentKey)!) : 0);
  const ordered = [...pages.values()].sort(
    (a, b) =>
      depth(a) - depth(b) ||
      a.title.localeCompare(b.title, 'fr', { numeric: true, sensitivity: 'base' }),
  );
  return { pages: ordered, markdown, csv, whiteboards, assets, skipped };
}

/** Lookup helpers for links and attachments inside the imported files. */
export class ImportResolver {
  private readonly pageByStrippedPath = new Map<string, string>();
  private readonly pageByName = new Map<string, string>();
  private readonly assetByName = new Map<string, string>();

  constructor(private readonly plan: ImportPlan) {
    const strip = (p: string) =>
      p
        .split('/')
        .map((seg) => stripNotionId(stripExtension(seg)))
        .join('/')
        .toLowerCase();
    for (const page of plan.pages) {
      if (!page.markdownPath) continue;
      this.pageByStrippedPath.set(strip(page.markdownPath), page.key);
      const name = page.title.toLowerCase();
      if (!this.pageByName.has(name)) this.pageByName.set(name, page.key);
    }
    for (const path of plan.assets.keys()) {
      const name = basename(path).toLowerCase();
      if (!this.assetByName.has(name)) this.assetByName.set(name, path);
    }
    this.strip = strip;
  }

  private readonly strip: (p: string) => string;

  /** Page key targeted by a Markdown link (relative `.md` path) from file `from`. */
  pageForLink(from: string, href: string): string | null {
    const path = resolveRelative(from, href);
    if (!path || !MARKDOWN.test(path)) return null;
    return this.pageByStrippedPath.get(this.strip(path)) ?? null;
  }

  /** Page key targeted by an Obsidian wikilink (`Note`, `Folder/Note`, `Note.md`). */
  pageForWikilink(target: string): string | null {
    const clean = target
      .split('#')[0]!
      .trim()
      .replace(/\.(md|markdown)$/i, '');
    if (!clean) return null;
    return (
      this.pageByStrippedPath.get(this.strip(`${clean}.md`)) ??
      this.pageByName.get(stripNotionId(basename(clean)).toLowerCase()) ??
      null
    );
  }

  /** Attachment path for a relative reference or (Obsidian) a bare file name anywhere in the vault. */
  assetFor(from: string, ref: string): string | null {
    const path = resolveRelative(from, ref);
    if (path && this.plan.assets.has(path)) return path;
    let name = ref.split('#')[0]!.split('?')[0]!;
    try {
      name = decodeURIComponent(name);
    } catch {
      /* keep */
    }
    return this.assetByName.get(basename(name).toLowerCase()) ?? null;
  }
}

/**
 * Notion writes the properties of a row as "Name: value" lines right after its title: they are
 * imported as database values, so they are removed from the document.
 */
export function stripPropertyLines(body: string, headers: readonly string[]): string {
  const names = new Set(headers.map((h) => h.trim().toLowerCase()));
  const lines = body.split('\n');
  let i = 0;
  while (i < lines.length && (lines[i]!.trim() === '' || /^#\s/.test(lines[i]!))) i++;
  const start = i;
  while (i < lines.length) {
    const m = /^([^:]{1,100}):\s?(.*)$/.exec(lines[i]!);
    if (!m || !names.has(m[1]!.trim().toLowerCase())) break;
    i++;
  }
  if (i === start) return body;
  return [...lines.slice(0, start), ...lines.slice(i)].join('\n');
}
