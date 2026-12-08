// Library ("Toutes les pages"): the workspace's pages by tab, like Notion's library. Each tab is a
// table of pages (expandable to their sub-pages) with where they live, who created them and when
// they were last changed or visited; the customizable view (tags, board, calendar) is a tab too.
import { useQuery } from '@tanstack/react-query';
import type { LibraryRow, LibraryView } from '@novio/shared';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Clock,
  Globe,
  Lock,
  Mic,
  Plus,
  Search,
  Share2,
  Star,
  Table2,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { StartMeetingDialog } from '@/components/meeting-recorder';
import { PageIcon } from '@/components/page-icon';
import { usePageContextMenu } from '@/components/page-menu';
import { Button } from '@/components/ui/button';
import { useAiStatus } from '@/lib/ai';
import { api } from '@/lib/api';
import { usePageMutations } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { CustomPagesView } from './pages-list';
import { useWorkspaceContext } from './outlet-context';

type Tab = Exclude<LibraryView, 'children'> | 'custom';
type Column = 'name' | 'sharing' | 'createdBy' | 'source' | 'updated' | 'visited' | 'created';

const TABS: { id: Tab; icon: LucideIcon }[] = [
  { id: 'team', icon: Users },
  { id: 'recent', icon: Clock },
  { id: 'favorites', icon: Star },
  { id: 'shared', icon: Share2 },
  { id: 'private', icon: Lock },
  { id: 'meetings', icon: Mic },
  { id: 'custom', icon: Table2 },
];

const COLUMNS: Record<Exclude<Tab, 'custom'>, Column[]> = {
  team: ['name', 'createdBy', 'source', 'updated'],
  recent: ['name', 'createdBy', 'source', 'updated', 'visited'],
  favorites: ['name', 'createdBy', 'source', 'updated'],
  shared: ['name', 'sharing', 'createdBy', 'source', 'updated'],
  private: ['name', 'updated'],
  meetings: ['name', 'created', 'source'],
};

/** Secondary columns are hidden on phones. */
const SECONDARY: Column[] = ['createdBy', 'source', 'visited'];

/** "Il y a 4 h" today, "6 juil." this year, "15 oct. 2025" before. */
function formatWhen(iso: string, language: string, t: (key: string) => string): string {
  const date = new Date(iso);
  const minutes = Math.round((Date.now() - date.getTime()) / 60_000);
  const relative = new Intl.RelativeTimeFormat(language, { numeric: 'always', style: 'short' });
  const capitalized = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  if (minutes < 1) return t('library.justNow');
  if (minutes < 60) return capitalized(relative.format(-minutes, 'minute'));
  if (new Date().toDateString() === date.toDateString())
    return capitalized(relative.format(-Math.round(minutes / 60), 'hour'));
  return date.toLocaleDateString(language, {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  });
}

function groupByMonth(rows: LibraryRow[]): Map<string, LibraryRow[]> {
  const groups = new Map<string, LibraryRow[]>();
  for (const row of rows) {
    const month = row.createdAt.slice(0, 7);
    groups.set(month, [...(groups.get(month) ?? []), row]);
  }
  return groups;
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function LibraryPage() {
  const { t } = useTranslation();
  const { workspace } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();
  const tab = (TABS.some((x) => x.id === params.get('tab')) ? params.get('tab') : 'team') as Tab;
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [sort, setSort] = useState<{ column: Column; desc: boolean } | null>(null);
  const [recording, setRecording] = useState(false);
  const { create } = usePageMutations(workspace.id);
  const navigate = useNavigate();
  const ai = useAiStatus();
  const editable = workspace.role !== 'guest';

  useEffect(() => {
    document.title = `${t('allPages.title')} · Novio`;
  }, [t]);
  const select = (next: Tab) => {
    setSort(null);
    setParams(next === 'team' ? {} : { tab: next }, { replace: true });
  };
  const newPage = async () => {
    const page = await create.mutateAsync({
      visibility: tab === 'team' ? 'workspace' : 'private',
    });
    void navigate(`/w/${workspace.id}/p/${page.id}`);
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[1220px] px-4 pb-24 pt-12 md:px-12 md:pt-16">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-3xl font-bold tracking-tight">{t('allPages.title')}</h1>
          {editable &&
            (tab === 'meetings' ? (
              ai.data?.transcribe && (
                <Button onClick={() => setRecording(true)}>
                  <Mic /> {t('library.newMeeting')}
                </Button>
              )
            ) : (
              <Button onClick={() => void newPage()} disabled={create.isPending}>
                <Plus /> {t('sidebar.newPage')}
              </Button>
            ))}
        </div>
        <div className="mt-6 flex items-center gap-2">
          <div
            role="tablist"
            aria-label={t('allPages.title')}
            className="flex min-w-0 flex-1 gap-1 overflow-x-auto"
          >
            {TABS.map(({ id, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => select(id)}
                className={cn(
                  'flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-sm',
                  tab === id
                    ? 'bg-muted font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-muted/60',
                )}
              >
                <Icon className="size-4" />
                {t(`library.tabs.${id}`)}
              </button>
            ))}
          </div>
          {tab !== 'custom' &&
            (searching ? (
              <div className="flex h-8 items-center gap-1 rounded-md border px-2">
                <Search className="size-4 text-muted-foreground" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('library.search')}
                  aria-label={t('library.search')}
                  className="w-36 bg-transparent text-sm outline-none"
                />
                <button
                  type="button"
                  aria-label={t('common.close')}
                  onClick={() => {
                    setQuery('');
                    setSearching(false);
                  }}
                >
                  <X className="size-3.5 text-muted-foreground" />
                </button>
              </div>
            ) : (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('library.search')}
                title={t('library.search')}
                onClick={() => setSearching(true)}
              >
                <Search />
              </Button>
            ))}
        </div>
        <div className="mt-4">
          {tab === 'custom' ? (
            <CustomPagesView />
          ) : (
            <LibraryTable
              key={tab}
              workspaceId={workspace.id}
              view={tab}
              query={query}
              sort={sort}
              onSort={(column) =>
                setSort((s) =>
                  s?.column === column ? { column, desc: !s.desc } : { column, desc: false },
                )
              }
            />
          )}
        </div>
      </div>
      <StartMeetingDialog workspaceId={workspace.id} open={recording} onOpenChange={setRecording} />
    </div>
  );
}

function useLibrary(workspaceId: string, view: LibraryView, parentId?: string) {
  return useQuery({
    queryKey: ['library', workspaceId, view, parentId ?? null],
    queryFn: () => api.pages.library(workspaceId, view, parentId),
  });
}

function sortRows(rows: LibraryRow[], sort: { column: Column; desc: boolean } | null) {
  if (!sort) return rows;
  const value = (r: LibraryRow): string => {
    switch (sort.column) {
      case 'createdBy':
        return fold(r.createdBy?.name ?? '');
      case 'sharing':
        // Public links first, then by number of people.
        return `${r.sharing?.publicLink ? 0 : 1}${String(r.sharing?.people.length ?? 0).padStart(4, '0')}`;
      case 'source':
        return fold(r.location.title);
      case 'updated':
        return r.updatedAt;
      case 'visited':
        return r.visitedAt ?? '';
      case 'created':
        return r.createdAt;
      default:
        return fold(r.title);
    }
  };
  const sorted = [...rows].sort((a, b) => value(a).localeCompare(value(b)));
  return sort.desc ? sorted.reverse() : sorted;
}

function LibraryTable({
  workspaceId,
  view,
  query,
  sort,
  onSort,
}: {
  workspaceId: string;
  view: Exclude<Tab, 'custom'>;
  query: string;
  sort: { column: Column; desc: boolean } | null;
  onSort: (column: Column) => void;
}) {
  const { t, i18n } = useTranslation();
  const rows = useLibrary(workspaceId, view);
  const columns = COLUMNS[view];
  const shown = useMemo(() => {
    const q = fold(query.trim());
    const filtered = (rows.data ?? []).filter((r) =>
      fold(r.title || t('common.untitled')).includes(q),
    );
    return sortRows(filtered, sort);
  }, [rows.data, query, sort, t]);

  if (rows.isPending) return null;
  if ((rows.data ?? []).length === 0) return <EmptyTab view={view} />;
  // Meeting notes are grouped by month of creation.
  const groups =
    view === 'meetings'
      ? [...groupByMonth(shown)].map(([month, items]) => ({
          label: new Date(`${month}-01T12:00:00`).toLocaleDateString(i18n.language, {
            month: 'short',
            year: 'numeric',
          }),
          items,
        }))
      : [{ label: null, items: shown }];

  return (
    <div className="space-y-6">
      {groups.map((group) => (
        <section key={group.label ?? 'all'}>
          {group.label && <h2 className="mb-2 px-1 text-sm font-medium">{group.label}</h2>}
          <table className="w-full table-fixed text-sm" data-testid="library-table">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                {columns.map((c) => (
                  <th
                    key={c}
                    className={cn(
                      'py-2 pr-3 font-normal',
                      c === 'name' ? 'w-[45%] md:w-[38%]' : '',
                      SECONDARY.includes(c) && 'hidden md:table-cell',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSort(c)}
                      className="flex items-center gap-1 hover:text-foreground"
                    >
                      {t(`library.columns.${c}`)}
                      {sort?.column === c &&
                        (sort.desc ? (
                          <ArrowDown className="size-3.5" />
                        ) : (
                          <ArrowUp className="size-3.5" />
                        ))}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {group.items.map((row) => (
                <LibraryRowView
                  key={row.id}
                  row={row}
                  depth={0}
                  columns={columns}
                  workspaceId={workspaceId}
                />
              ))}
            </tbody>
          </table>
        </section>
      ))}
      {shown.length === 0 && (
        <p className="py-8 text-center text-sm text-muted-foreground">{t('library.noMatch')}</p>
      )}
    </div>
  );
}

function LibraryRowView({
  row,
  depth,
  columns,
  workspaceId,
}: {
  row: LibraryRow;
  depth: number;
  columns: Column[];
  workspaceId: string;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const pageMenu = usePageContextMenu();
  const cell = (column: Column): ReactNode => {
    switch (column) {
      case 'name':
        return (
          <div className="flex min-w-0 items-center gap-1" style={{ paddingLeft: depth * 20 }}>
            {row.childCount > 0 ? (
              <button
                type="button"
                onClick={() => setOpen((o) => !o)}
                aria-label={open ? t('common.collapse') : t('common.expand')}
                aria-expanded={open}
                className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted"
              >
                {open ? (
                  <ChevronDown className="size-3.5" />
                ) : (
                  <ChevronRight className="size-3.5" />
                )}
              </button>
            ) : (
              <span className="size-5 shrink-0" />
            )}
            <Link
              to={`/w/${workspaceId}/p/${row.id}`}
              className="flex min-w-0 items-center gap-2 font-medium hover:underline"
            >
              <PageIcon icon={row.icon} kind={row.kind} className="size-4 shrink-0" />
              <span className="truncate">{row.title || t('common.untitled')}</span>
            </Link>
          </div>
        );
      case 'sharing': {
        const people = row.sharing?.people ?? [];
        return (
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            {row.sharing?.publicLink && (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                <Globe className="size-3.5" />
                {t('library.sharing.publicLink')}
              </span>
            )}
            {people.length > 0 && (
              <span
                className="inline-flex min-w-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs"
                title={people.map((p) => p.name).join(', ')}
              >
                <Users className="size-3.5 shrink-0" />
                <span className="hidden truncate md:inline">
                  {people.length <= 2
                    ? people.map((p) => p.name).join(', ')
                    : t('library.sharing.people', { count: people.length })}
                </span>
                {/* Phones: the number only (names in the tooltip). */}
                <span className="tabular-nums md:hidden">{people.length}</span>
              </span>
            )}
          </span>
        );
      }
      case 'createdBy':
        return row.createdBy ? (
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-medium uppercase">
              {row.createdBy.name.charAt(0)}
            </span>
            <span className="truncate">{row.createdBy.name}</span>
          </span>
        ) : (
          <span className="text-muted-foreground">{t('common.formerMember')}</span>
        );
      case 'source': {
        const loc = row.location;
        if (loc.type === 'page')
          return (
            <Link
              to={`/w/${workspaceId}/p/${loc.pageId}`}
              className="flex min-w-0 items-center gap-1.5 hover:underline"
            >
              <PageIcon icon={loc.icon} kind={loc.kind ?? 'page'} className="size-4 shrink-0" />
              <span className="truncate">{loc.title || t('common.untitled')}</span>
            </Link>
          );
        const Icon = loc.type === 'workspace' ? Users : Lock;
        return (
          <span className="flex min-w-0 items-center gap-1.5">
            <Icon className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">
              {t(loc.type === 'workspace' ? 'library.source.workspace' : 'library.source.private')}
            </span>
          </span>
        );
      }
      case 'updated':
        return formatWhen(row.updatedAt, i18n.language, t);
      case 'created':
        return formatWhen(row.createdAt, i18n.language, t);
      case 'visited':
        return row.visitedAt ? formatWhen(row.visitedAt, i18n.language, t) : '—';
    }
  };
  return (
    <>
      <tr
        className="border-b hover:bg-muted/40"
        data-testid="library-row"
        onContextMenu={pageMenu?.(row.id)}
      >
        {columns.map((c) => (
          <td
            key={c}
            className={cn(
              'truncate py-2 pr-3',
              c !== 'name' && 'text-muted-foreground',
              SECONDARY.includes(c) && 'hidden md:table-cell',
            )}
          >
            {cell(c)}
          </td>
        ))}
      </tr>
      {open && (
        <LibraryChildren
          parentId={row.id}
          depth={depth + 1}
          columns={columns}
          workspaceId={workspaceId}
        />
      )}
    </>
  );
}

function LibraryChildren({
  parentId,
  depth,
  columns,
  workspaceId,
}: {
  parentId: string;
  depth: number;
  columns: Column[];
  workspaceId: string;
}) {
  const children = useLibrary(workspaceId, 'children', parentId);
  return (
    <>
      {children.data?.map((row) => (
        <LibraryRowView
          key={row.id}
          row={row}
          depth={depth}
          columns={columns}
          workspaceId={workspaceId}
        />
      ))}
    </>
  );
}

function EmptyTab({ view }: { view: Exclude<Tab, 'custom'> }) {
  const { t } = useTranslation();
  const Icon = TABS.find((x) => x.id === view)!.icon;
  return (
    <div className="flex flex-col items-center gap-2 py-24 text-center">
      <Icon className="size-7 text-muted-foreground" />
      <p className="text-sm font-medium">{t(`library.empty.${view}.title`)}</p>
      <p className="max-w-sm text-sm text-muted-foreground">{t(`library.empty.${view}.hint`)}</p>
    </div>
  );
}
