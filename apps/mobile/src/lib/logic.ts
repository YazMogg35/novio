// Pure helpers (no React Native imports): unit-tested with Vitest.
import {
  applyView,
  buildTree,
  toDay,
  type DbProperty,
  type DbRow,
  type DbView,
  type PageSummary,
  type TreeNode,
} from '@novio/shared';

/** Normalises what the user typed as server address ("notes.example.com" → "https://notes.example.com"). */
export function normalizeServerUrl(input: string): string | null {
  let value = input.trim();
  if (!value) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `https://${value}`;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (!url.hostname) return null;
    const path = url.pathname.replace(/\/+$/, '');
    return `${url.protocol}//${url.host}${path}`;
  } catch {
    return null;
  }
}

export interface SharedContent {
  text?: string | null;
  webUrl?: string | null;
  title?: string | null;
}

/** Title and Markdown body of the note created from something shared by another app. */
export function noteFromShare(share: SharedContent, fallbackTitle: string) {
  const text = (share.text ?? '').trim();
  const url = share.webUrl?.trim() || null;
  const firstLine =
    text
      .split('\n')
      .find((l) => l.trim())
      ?.trim() ?? '';
  const titleSource =
    share.title?.trim() || (firstLine && firstLine !== url ? firstLine : '') || url;
  const title = (titleSource || fallbackTitle).slice(0, 120);
  let markdown = text;
  if (url && !text.includes(url)) markdown = markdown ? `${markdown}\n\n${url}` : url;
  return { title, markdown };
}

export interface TreeRow {
  page: PageSummary;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

export type PageSection = 'shared' | 'private' | 'sharedWithMe';

/** Splits the pages like the web sidebar (templates are hidden in the app). */
export function sectionOf(page: PageSummary, userId: string, isGuest: boolean): PageSection {
  if (isGuest) return 'sharedWithMe';
  if (page.visibility === 'private') return page.ownerId === userId ? 'private' : 'sharedWithMe';
  return 'shared';
}

/** Visible rows of the page tree given the set of expanded page ids. */
export function visibleRows(
  pages: readonly PageSummary[],
  expanded: ReadonlySet<string>,
  filter?: (root: PageSummary) => boolean,
): TreeRow[] {
  const ids = new Set(pages.map((p) => p.id));
  // Pages whose parent is not visible (shared sub-pages) appear at the root. Database rows are
  // listed in their database.
  const items = pages
    .filter((p) => !p.isTemplate && !(p.kind === 'db_row' && p.parentId && ids.has(p.parentId)))
    .map((p) => (p.parentId && !ids.has(p.parentId) ? { ...p, parentId: null } : p));
  const rows: TreeRow[] = [];
  const walk = (nodes: TreeNode<PageSummary>[], depth: number) => {
    for (const node of nodes) {
      const { children, ...page } = node;
      const open = expanded.has(page.id);
      rows.push({ page, depth, hasChildren: children.length > 0, expanded: open });
      if (open) walk(children, depth + 1);
    }
  };
  walk(
    buildTree(items).filter((n) => !filter || filter(n)),
    0,
  );
  return rows;
}

/** File-name-safe key for a server URL (offline cache directory). */
export function serverKey(serverUrl: string): string {
  let h = 0x811c9dc5;
  for (const c of serverUrl) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  const host = serverUrl.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '_');
  return `${host.slice(0, 40)}_${h.toString(16)}`;
}

// --------------------------------------------------------------------- pages lists (tags, collections)

/** Computed columns, same ids as the web app ("All pages"). */
export const COMPUTED_PROPERTIES: DbProperty[] = [
  { id: '__created', name: 'created', type: 'created_time' },
  { id: '__updated', name: 'updated', type: 'updated_time' },
];

export const listView = (filters: DbView['filters'] = []): DbView => ({
  id: 'list',
  name: 'list',
  type: 'table',
  filters,
  sorts: [{ propertyId: '__updated', direction: 'desc' }],
  hiddenProperties: [],
});

const toRow = (p: PageSummary): DbRow => ({
  id: p.id,
  title: p.title,
  icon: p.icon,
  position: p.position,
  values: p.values,
  createdBy: '',
  lastEditedBy: null,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});

/** Pages of the workspace through a view (tag, collection…), optionally narrowed by a search text. */
export function pagesForView(
  pages: readonly PageSummary[],
  properties: readonly DbProperty[],
  view: DbView,
  search = '',
): PageSummary[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const needle = search.trim().toLowerCase();
  const rows = pages
    .filter((p) => p.kind !== 'db_row' && !p.isTemplate)
    .filter((p) => !needle || p.title.toLowerCase().includes(needle))
    .map(toRow);
  return applyView(rows, [...properties, ...COMPUTED_PROPERTIES], view).map((r) => byId.get(r.id)!);
}

/** The 7 days (Monday first) of the week containing `day` (YYYY-MM-DD). */
export function weekOf(day: string): string[] {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return Array.from({ length: 7 }, () => {
    const value = toDay(d);
    d.setDate(d.getDate() + 1);
    return value;
  });
}

export function shiftDay(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() + days);
  return toDay(d);
}

/** The pages without those removed during this session, nor their sub-pages. */
export function withoutRemoved<T extends Pick<PageSummary, 'id' | 'parentId'>>(
  pages: T[],
  ids: ReadonlySet<string>,
): T[] {
  if (ids.size === 0) return pages;
  const parents = new Map(pages.map((p) => [p.id, p.parentId]));
  const isRemoved = (id: string | null): boolean => {
    for (let cur = id, depth = 0; cur && depth < 100; cur = parents.get(cur) ?? null, depth++)
      if (ids.has(cur)) return true;
    return false;
  };
  return pages.filter((p) => !isRemoved(p.id));
}

/** Address of a page in the web app (opens it for the people who have access). */
/** Page ids are UUIDs (route parameters may come from a link opened in the app). */
export const isPageId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export const pageWebUrl = (serverUrl: string, page: { id: string; workspaceId: string }) =>
  `${serverUrl.replace(/\/+$/, '')}/w/${page.workspaceId}/p/${page.id}`;
