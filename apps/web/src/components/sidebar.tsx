import {
  buildTree,
  type MovePageBody,
  type PageSummary,
  type TreeNode,
  type Workspace,
} from '@novio/shared';
import {
  Mic,
  AppWindow,
  ArrowDownAZ,
  ListOrdered,
  Columns2,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  Copy,
  Download,
  House,
  LogOut,
  MoreHorizontal,
  Pencil,
  FilePlus2,
  FileUp,
  Files,
  Bookmark,
  FolderInput,
  FolderPlus,
  Plus,
  Search,
  Sparkles,
  Settings,
  Shapes,
  SquarePen,
  Table2,
  Star,
  StarOff,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useInstallPrompt } from '@/lib/pwa';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useNavigate, useParams } from 'react-router';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/lib/auth';
import { useFavorites, usePageMutations, usePages } from '@/lib/queries';
import { toast } from 'sonner';
import { useAiStatus } from '@/lib/ai';
import { useAssistant } from '@/lib/assistant';
import { StartMeetingDialog } from './meeting-recorder';
import { tabs } from '@/lib/tabs';
import { trashWithUndo } from '@/lib/trash';
import { useCollectionMutations, useCollections, usePageProperties } from '@/lib/page-properties';
import { OPTION_COLORS } from './database/colors';
import { TAGS_PROPERTY } from '@novio/shared';
import { ImportDialog } from './import-dialog';
import { MoveDialog } from './move-dialog';
import { NewWorkspaceDialog } from './workspace-dialog';
import { NotificationsButton } from './notifications';
import { dropZoneFor, isInSubtree, moveForDrop, type DropZone } from '@/lib/tree-dnd';
import { cn } from '@/lib/utils';
import { PageIcon } from './page-icon';

const EXPANDED_KEY = 'novio-expanded';

function useExpanded() {
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(EXPANDED_KEY, JSON.stringify([...expanded]));
    } catch {
      /* storage unavailable */
    }
  }, [expanded]);
  const toggle = (id: string, force?: boolean) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (force ?? !next.has(id)) next.add(id);
      else next.delete(id);
      return next;
    });
  return { expanded, toggle };
}

function NavItem({
  to,
  icon,
  children,
  end,
}: {
  to: string;
  icon: ReactNode;
  children: ReactNode;
  end?: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cn(
          'flex h-[30px] items-center gap-2 rounded-md px-2 text-sm font-medium text-sidebar-foreground hover:bg-sidebar-hover [&_svg]:size-[18px]',
          isActive && 'bg-sidebar-hover text-foreground',
        )
      }
    >
      {icon}
      <span className="truncate">{children}</span>
    </NavLink>
  );
}

export function Sidebar({
  workspace,
  workspaces,
  onCollapse,
  onSearch,
}: {
  workspace: Workspace;
  workspaces: Workspace[];
  onCollapse: () => void;
  onSearch: () => void;
}) {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const ws = workspace.id;
  const pages = usePages(ws);
  const favorites = useFavorites(ws);
  const mutations = usePageMutations(ws);
  const { expanded, toggle } = useExpanded();
  const [newWorkspace, setNewWorkspace] = useState(false);
  const [importing, setImporting] = useState(false);
  const aiStatus = useAiStatus();
  const install = useInstallPrompt();
  const [recording, setRecording] = useState(false);
  const canEdit = workspace.role !== 'guest';

  const { shared, priv, sharedWithMe, templates } = useMemo(() => {
    const all = pages.data ?? [];
    const ids = new Set(all.map((p) => p.id));
    // Database rows are listed in their database, not in the tree (unless shared on their own).
    const tree = buildTree(
      all.filter((p) => p.kind !== 'db_row' || !p.parentId || !ids.has(p.parentId)),
    );
    const groups = {
      shared: [] as typeof tree,
      priv: [] as typeof tree,
      sharedWithMe: [] as typeof tree,
      templates: [] as typeof tree,
    };
    for (const root of tree) {
      if (root.isTemplate) groups.templates.push(root);
      // Guests only see pages shared with them; members see others' private pages they were given.
      else if (
        workspace.role === 'guest' ||
        (root.visibility === 'private' && root.ownerId !== user?.id)
      )
        groups.sharedWithMe.push(root);
      else if (root.visibility === 'workspace') groups.shared.push(root);
      else groups.priv.push(root);
    }
    return groups;
  }, [pages.data, workspace.role, user?.id]);

  const parentOf = useMemo(() => {
    const map = new Map((pages.data ?? []).map((p) => [p.id, p.parentId]));
    return (id: string) => map.get(id);
  }, [pages.data]);

  // The open page is always visible in the tree: unfold its ancestors.
  // (the page shown in the main area, also when it is opened from the journal)
  const activeId = useAssistant().page?.id;
  useEffect(() => {
    if (!activeId || !pages.data) return;
    const missing: string[] = [];
    for (let id = parentOf(activeId); id; id = parentOf(id))
      if (!expanded.has(id)) missing.push(id);
    for (const id of missing) toggle(id, true);
  }, [activeId, pages.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const kindOf = useMemo(() => {
    const map = new Map((pages.data ?? []).map((p) => [p.id, p.kind]));
    return (id: string) => map.get(id);
  }, [pages.data]);

  const onMove = (draggedId: string, body: MovePageBody) => {
    // Databases only contain their rows, rows stay in their database.
    const intoDatabase = body.parentId ? kindOf(body.parentId) === 'database' : false;
    if (intoDatabase !== (kindOf(draggedId) === 'db_row')) return;
    if (kindOf(draggedId) === 'db_row' && body.parentId !== parentOf(draggedId)) return;
    mutations.move.mutate({ id: draggedId, body });
    if (body.parentId && body.afterId === undefined) toggle(body.parentId, true);
  };

  const createPage = async (
    opts: {
      parentId?: string;
      visibility?: 'private' | 'workspace';
      kind?: 'page' | 'database' | 'folder' | 'whiteboard';
    } = {},
  ) => {
    const page = await mutations.create.mutateAsync(opts);
    if (opts.parentId) toggle(opts.parentId, true);
    void navigate(`/w/${ws}/p/${page.id}`);
  };

  return (
    <aside className="flex h-full w-full flex-col bg-sidebar text-sidebar-foreground">
      <NewWorkspaceDialog open={newWorkspace} onOpenChange={setNewWorkspace} />
      <div className="group/header flex items-center gap-1 p-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-sidebar-hover">
              <span className="flex size-6 shrink-0 items-center justify-center rounded bg-primary/15 text-xs font-semibold text-primary">
                {workspace.icon ?? workspace.name.charAt(0).toUpperCase()}
              </span>
              <span className="truncate text-sm font-semibold text-foreground">
                {workspace.name}
              </span>
              <ChevronDown className="size-3.5 shrink-0 opacity-60" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuLabel>{user?.email}</DropdownMenuLabel>
            {workspaces
              .filter((w) => !w.archivedAt || w.id === ws)
              .map((w) => (
                <DropdownMenuItem key={w.id} onSelect={() => void navigate(`/w/${w.id}`)}>
                  <span className="flex size-5 items-center justify-center rounded bg-primary/15 text-[11px] font-semibold text-primary">
                    {w.icon ?? w.name.charAt(0).toUpperCase()}
                  </span>
                  <span className="truncate">{w.name}</span>
                  {w.id === ws && <span className="ml-auto text-xs text-muted-foreground">✓</span>}
                </DropdownMenuItem>
              ))}
            <DropdownMenuItem onSelect={() => setNewWorkspace(true)}>
              <Plus />
              {t('workspace.new')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {install && (
              <DropdownMenuItem onSelect={() => void install()}>
                <Download />
                {t('offline.install')}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => void logout()}>
              <LogOut />
              {t('sidebar.logout')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          variant="ghost"
          size="icon"
          className="opacity-0 transition-opacity group-hover/header:opacity-100 focus-visible:opacity-100"
          onClick={onCollapse}
          aria-label={t('sidebar.collapse')}
          title={t('sidebar.collapse')}
        >
          <ChevronsLeft />
        </Button>
      </div>

      <nav className="space-y-px px-2">
        <button
          onClick={onSearch}
          className="flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-sidebar-hover [&_svg]:size-[18px]"
        >
          <Search />
          <span className="flex-1 text-left">{t('sidebar.search')}</span>
          <kbd className="text-[11px] font-normal text-muted-foreground/70">
            {navigator.platform.startsWith('Mac') ? '⌘K' : 'Ctrl+K'}
          </kbd>
        </button>
        <NotificationsButton workspaceId={ws} />
        {aiStatus.data?.transcribe && canEdit && (
          <button
            onClick={() => setRecording(true)}
            className="flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-sidebar-hover [&_svg]:size-[18px]"
          >
            <Mic className="text-red-500" />
            {t('meetings.start')}
          </button>
        )}
        <StartMeetingDialog workspaceId={ws} open={recording} onOpenChange={setRecording} />
        {aiStatus.data?.chat && (
          <NavItem to={`/w/${ws}/ai`} icon={<Sparkles className="text-primary" />}>
            {t('ai.ask.title')}
          </NavItem>
        )}
        <NavItem to={`/w/${ws}`} end icon={<House />}>
          {t('sidebar.home')}
        </NavItem>
        <NavItem to={`/w/${ws}/all`} icon={<Files />}>
          {t('allPages.title')}
        </NavItem>
        <NavItem to={`/w/${ws}/journal`} icon={<CalendarDays />}>
          {t('journal.title')}
        </NavItem>
        <NavItem to={`/settings?ws=${ws}`} icon={<Settings />}>
          {t('sidebar.settings')}
        </NavItem>
        {canEdit && (
          <button
            onClick={() => void createPage()}
            className="flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-sidebar-hover [&_svg]:size-[18px]"
          >
            <SquarePen />
            {t('sidebar.newPage')}
          </button>
        )}
        {canEdit && (
          <button
            onClick={() => void createPage({ kind: 'database' })}
            className="flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-sm hover:bg-sidebar-hover [&_svg]:size-[18px]"
          >
            <Table2 />
            {t('database.new')}
          </button>
        )}
        {canEdit && (
          <button
            onClick={() => void createPage({ kind: 'folder' })}
            className="flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-sm hover:bg-sidebar-hover [&_svg]:size-[18px]"
          >
            <FolderPlus />
            {t('folder.new')}
          </button>
        )}
      </nav>

      <div className="mt-4 flex-1 space-y-4 overflow-y-auto px-2 pb-4">
        {(favorites.data?.length ?? 0) > 0 && (
          <Section title={t('sidebar.favorites')}>
            {favorites.data!.map((p) => (
              <TreeRow
                key={p.id}
                node={{ ...p, children: [] }}
                depth={0}
                ws={ws}
                expanded={expanded}
                toggle={toggle}
                canEdit={canEdit}
                mutations={mutations}
                createPage={createPage}
                favoriteIds={favoriteIdSet(favorites.data)}
                siblings={[]}
                parentOf={parentOf}
                onMove={onMove}
                leaf
              />
            ))}
          </Section>
        )}
        {/* Always shown (except to guests): where pages visible to every member are created. */}
        {(shared.length > 0 || workspace.role !== 'guest') && (
          <Section
            title={t('sidebar.shared')}
            onDropPage={
              canEdit ? (id) => onMove(id, { parentId: null, visibility: 'workspace' }) : undefined
            }
            onAddPage={
              canEdit ? (kind) => void createPage({ visibility: 'workspace', kind }) : undefined
            }
            addLabel={t('sidebar.addPage')}
          >
            <Tree
              nodes={shared}
              parentOf={parentOf}
              onMove={onMove}
              ws={ws}
              expanded={expanded}
              toggle={toggle}
              canEdit={canEdit}
              mutations={mutations}
              createPage={createPage}
              favoriteIds={favoriteIdSet(favorites.data)}
            />
          </Section>
        )}
        {sharedWithMe.length > 0 && (
          <Section title={t('sidebar.sharedWithMe')}>
            <Tree
              nodes={sharedWithMe}
              parentOf={parentOf}
              onMove={onMove}
              ws={ws}
              expanded={expanded}
              toggle={toggle}
              canEdit={canEdit}
              mutations={mutations}
              createPage={createPage}
              favoriteIds={favoriteIdSet(favorites.data)}
            />
          </Section>
        )}
        {workspace.role !== 'guest' && (
          <Section
            title={t('sidebar.private')}
            onDropPage={
              canEdit ? (id) => onMove(id, { parentId: null, visibility: 'private' }) : undefined
            }
            onAddPage={
              canEdit ? (kind) => void createPage({ visibility: 'private', kind }) : undefined
            }
            addLabel={t('sidebar.addPage')}
          >
            <Tree
              nodes={priv}
              parentOf={parentOf}
              onMove={onMove}
              ws={ws}
              expanded={expanded}
              toggle={toggle}
              canEdit={canEdit}
              mutations={mutations}
              createPage={createPage}
              favoriteIds={favoriteIdSet(favorites.data)}
            />
          </Section>
        )}
        {canEdit && <TagsAndCollections ws={ws} />}
        {templates.length > 0 && (
          <Section title={t('templates.section')}>
            <Tree
              nodes={templates}
              parentOf={parentOf}
              onMove={onMove}
              ws={ws}
              expanded={expanded}
              toggle={toggle}
              canEdit={canEdit}
              mutations={mutations}
              createPage={createPage}
              favoriteIds={favoriteIdSet(favorites.data)}
            />
          </Section>
        )}
      </div>

      <div className="border-t border-border/60 p-2">
        {canEdit && (
          <button
            onClick={() => setImporting(true)}
            className="flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-sidebar-hover [&_svg]:size-[18px]"
          >
            <FileUp />
            {t('importer.action')}
          </button>
        )}
        <ImportDialog
          workspaceId={ws}
          allowShared={canEdit}
          open={importing}
          onOpenChange={setImporting}
        />
        <NavItem to={`/w/${ws}/trash`} icon={<Trash2 />}>
          {t('sidebar.trash')}
        </NavItem>
      </div>
    </aside>
  );
}

const favoriteIdSet = (favs: PageSummary[] | undefined) => new Set((favs ?? []).map((f) => f.id));

/** Id of the page being dragged in the sidebar (HTML5 drag data is unreadable during dragover). */
let draggedPageId: string | null = null;
const DRAG_TYPE = 'application/x-novio-page';

/** Tags (options of the workspace "Tags" property) and collections (saved views). */
function TagsAndCollections({ ws }: { ws: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const schema = usePageProperties(ws);
  const collections = useCollections(ws);
  const { create } = useCollectionMutations(ws);
  const tags = schema.data?.properties.find((p) => p.id === TAGS_PROPERTY)?.options ?? [];
  const link = 'flex h-[28px] items-center gap-2 rounded-md px-2 text-sm hover:bg-sidebar-hover';
  return (
    <>
      <Section title={t('tags.title')}>
        {tags.length === 0 ? (
          <p className="px-2 py-1 text-xs text-muted-foreground">{t('tags.empty')}</p>
        ) : (
          tags.map((tag) => (
            <NavLink
              key={tag.id}
              to={`/w/${ws}/tags/${tag.id}`}
              className={({ isActive }) => cn(link, isActive && 'bg-sidebar-hover font-medium')}
            >
              <span className={cn('size-2.5 shrink-0 rounded-full', OPTION_COLORS[tag.color])} />
              <span className="truncate">{tag.name}</span>
            </NavLink>
          ))
        )}
      </Section>
      <Section
        title={t('collections.title')}
        addLabel={t('collections.new')}
        onAdd={() =>
          create.mutate(
            {
              name: t('collections.newName'),
              view: {
                id: 'collection',
                name: t('collections.newName'),
                type: 'table',
                filters: [],
                sorts: [],
                hiddenProperties: [],
              },
            },
            { onSuccess: (c) => void navigate(`/w/${ws}/collections/${c.id}`) },
          )
        }
      >
        {(collections.data ?? []).map((c) => (
          <NavLink
            key={c.id}
            to={`/w/${ws}/collections/${c.id}`}
            className={({ isActive }) => cn(link, isActive && 'bg-sidebar-hover font-medium')}
          >
            <Bookmark className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{c.name}</span>
          </NavLink>
        ))}
      </Section>
    </>
  );
}

function Section({
  title,
  onAdd,
  onAddPage,
  addLabel,
  onDropPage,
  children,
}: {
  title: string;
  onAdd?: () => void;
  /** "+" offering a page or a folder (instead of `onAdd`). */
  onAddPage?: (kind: NewPageKind) => void;
  addLabel?: string;
  onDropPage?: (pageId: string) => void;
  children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  return (
    <div>
      <div
        className={cn(
          'group/section flex h-7 items-center justify-between rounded-md px-2',
          over && 'bg-accent ring-1 ring-primary/40',
        )}
        onDragOver={(e) => {
          if (!onDropPage || !draggedPageId) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          setOver(false);
          if (!onDropPage || !draggedPageId) return;
          e.preventDefault();
          onDropPage(draggedPageId);
        }}
      >
        <span className="text-xs font-medium text-muted-foreground">{title}</span>
        {onAddPage ? (
          <AddPageMenu
            label={addLabel ?? ''}
            className="opacity-0 group-hover/section:opacity-100 data-[state=open]:opacity-100"
            onAdd={onAddPage}
          />
        ) : (
          onAdd && (
            <Button
              variant="ghost"
              size="icon"
              className="size-5 opacity-0 group-hover/section:opacity-100"
              onClick={onAdd}
              aria-label={addLabel}
              title={addLabel}
            >
              <Plus />
            </Button>
          )
        )}
      </div>
      <div className="space-y-px">{children}</div>
    </div>
  );
}

type NewPageKind = 'page' | 'folder' | 'whiteboard';

/** "+" of the sidebar: a new page, folder or whiteboard at this place. */
function AddPageMenu({
  label,
  className,
  onAdd,
}: {
  label: string;
  className?: string;
  onAdd: (kind: NewPageKind) => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn('size-5', className)}
          aria-label={label}
          title={label}
        >
          <Plus />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={() => onAdd('page')}>
          <SquarePen />
          {t('sidebar.newPage')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAdd('folder')}>
          <FolderPlus />
          {t('folder.new')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAdd('whiteboard')}>
          <Shapes />
          {t('whiteboard.new')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface TreeProps {
  ws: string;
  expanded: Set<string>;
  toggle: (id: string, force?: boolean) => void;
  canEdit: boolean;
  mutations: ReturnType<typeof usePageMutations>;
  createPage: (opts?: {
    parentId?: string;
    kind?: 'page' | 'folder' | 'whiteboard';
  }) => Promise<void>;
  favoriteIds: Set<string>;
  parentOf: (id: string) => string | null | undefined;
  onMove: (draggedId: string, body: MovePageBody) => void;
}

function Tree({ nodes, ...props }: TreeProps & { nodes: TreeNode<PageSummary>[] }) {
  const { t } = useTranslation();
  if (nodes.length === 0)
    return <p className="px-2 py-1 text-[13px] text-muted-foreground/70">{t('sidebar.noPages')}</p>;
  const siblings = nodes.map((n) => n.id);
  return nodes.map((n) => <TreeRow key={n.id} node={n} depth={0} siblings={siblings} {...props} />);
}

function TreeRow({
  node,
  depth,
  leaf,
  siblings,
  ...props
}: TreeProps & {
  node: TreeNode<PageSummary>;
  depth: number;
  leaf?: boolean;
  siblings: string[];
}) {
  const { t } = useTranslation();
  const { pageId } = useParams();
  const navigate = useNavigate();
  const { ws, expanded, toggle, canEdit, mutations, createPage, favoriteIds, parentOf, onMove } =
    props;
  const [dropZone, setDropZone] = useState<DropZone | null>(null);

  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(node.title);
  // A database's rows are opened from the database itself, never listed in the tree.
  const expandable = !leaf && node.kind !== 'database' && node.kind !== 'whiteboard';
  const alphabetical = node.childrenOrder === 'title';
  const isOpen = expandable && expanded.has(node.id);
  const active = pageId === node.id;
  const activeShown = useAssistant().page?.id ?? pageId;
  const isFavorite = favoriteIds.has(node.id);
  const [moving, setMoving] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const draggable = canEdit && !leaf && !renaming;

  const acceptsDrop = () =>
    draggable && draggedPageId !== null && !isInSubtree(draggedPageId, node.id, parentOf);

  const commitRename = () => {
    setRenaming(false);
    if (draft !== node.title) mutations.update.mutate({ id: node.id, body: { title: draft } });
  };

  return (
    <div>
      {moving && (
        <MoveDialog page={node} open={moving} onOpenChange={setMoving} allowRoot={canEdit} />
      )}
      <div
        className={cn(
          'group/row relative flex h-[30px] items-center gap-1 rounded-md pr-1 text-sm hover:bg-sidebar-hover',
          active && 'bg-sidebar-hover font-medium text-foreground',
          dropZone === 'inside' && 'bg-accent ring-1 ring-primary/40',
          dropZone === 'before' &&
            'before:absolute before:inset-x-1 before:-top-px before:h-0.5 before:rounded before:bg-primary',
          dropZone === 'after' &&
            'after:absolute after:inset-x-1 after:-bottom-px after:h-0.5 after:rounded after:bg-primary',
        )}
        style={{ paddingLeft: 4 + depth * 14 }}
        data-page-id={node.id}
        draggable={draggable}
        title={draggable ? t('sidebar.dragHint') : undefined}
        // Right click: the page's own menu instead of the browser's.
        onContextMenu={(e) => {
          if (!canEdit || renaming) return;
          e.preventDefault();
          setMenuOpen(true);
        }}
        onDragStart={(e) => {
          draggedPageId = node.id;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData(DRAG_TYPE, node.id);
        }}
        onDragEnd={() => {
          draggedPageId = null;
          setDropZone(null);
        }}
        onDragOver={(e) => {
          if (!acceptsDrop()) return;
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          setDropZone(dropZoneFor(e.clientY - rect.top, rect.height));
        }}
        onDragLeave={() => setDropZone(null)}
        onDrop={(e) => {
          const zone = dropZone;
          setDropZone(null);
          if (!zone || !acceptsDrop()) return;
          e.preventDefault();
          const body = moveForDrop(
            draggedPageId!,
            { id: node.id, parentId: node.parentId, visibility: node.visibility, siblings },
            zone,
          );
          if (body) onMove(draggedPageId!, body);
          draggedPageId = null;
        }}
      >
        {!leaf && !expandable && <span className="size-5 shrink-0" aria-hidden />}
        {expandable && (
          <button
            className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-black/5 dark:hover:bg-white/10"
            onClick={() => toggle(node.id)}
            aria-label={isOpen ? t('common.collapse') : t('common.expand')}
          >
            {isOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
        )}
        {renaming ? (
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename();
              if (e.key === 'Escape') {
                setDraft(node.title);
                setRenaming(false);
              }
            }}
            className="h-6 min-w-0 flex-1 rounded border border-input bg-background px-1.5 text-sm outline-none"
          />
        ) : (
          <Link
            to={`/w/${ws}/p/${node.id}`}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-1"
            // Opening a folder also unfolds it in the tree.
            onClick={() => node.kind === 'folder' && !leaf && toggle(node.id, true)}
            // Middle click: open in a new tab of the app.
            onAuxClick={(e) => {
              if (e.button !== 1) return;
              e.preventDefault();
              void navigate(tabs.open(`/w/${ws}/p/${node.id}`).path);
            }}
          >
            <PageIcon icon={node.icon} kind={node.kind} open={isOpen} />
            <span className="truncate">{node.title || t('common.untitled')}</span>
          </Link>
        )}
        {canEdit && !renaming && (
          <div className="flex items-center opacity-0 group-hover/row:opacity-100 has-[[data-state=open]]:opacity-100">
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-5"
                  aria-label={t('common.actions')}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem
                  onSelect={() => void navigate(tabs.open(`/w/${ws}/p/${node.id}`).path)}
                >
                  <AppWindow />
                  {t('tabs.openInNewTab')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => tabs.split(node.id)} className="hidden md:flex">
                  <Columns2 />
                  {t('tabs.openSide')}
                </DropdownMenuItem>
                {(node.kind === 'folder' || node.kind === 'page') && !leaf && (
                  <DropdownMenuItem
                    onSelect={() => void createPage({ parentId: node.id, kind: 'folder' })}
                  >
                    <FolderPlus />
                    {t('folder.newHere')}
                  </DropdownMenuItem>
                )}
                {node.kind === 'folder' && !leaf && (
                  <DropdownMenuItem
                    onSelect={() =>
                      mutations.update.mutate({
                        id: node.id,
                        body: { childrenOrder: alphabetical ? 'manual' : 'title' },
                      })
                    }
                  >
                    {alphabetical ? <ListOrdered /> : <ArrowDownAZ />}
                    {alphabetical ? t('folder.sortManual') : t('folder.sortAlphabetical')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onSelect={() => mutations.favorite.mutate({ id: node.id, on: !isFavorite })}
                >
                  {isFavorite ? <StarOff /> : <Star />}
                  {isFavorite ? t('sidebar.removeFavorite') : t('sidebar.addFavorite')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    setDraft(node.title);
                    setRenaming(true);
                  }}
                >
                  <Pencil />
                  {t('sidebar.rename')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setMoving(true)}>
                  <FolderInput />
                  {t('move.action')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => mutations.duplicate.mutate(node.id)}>
                  <Copy />
                  {t('sidebar.duplicate')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  destructive
                  onSelect={() =>
                    trashWithUndo(mutations, node.id, {
                      title: node.title,
                      // The open page (or one of its sub-pages) goes to the trash: leave it.
                      leave: () => {
                        const shown = activeShown;
                        if (shown && (shown === node.id || isInSubtree(node.id, shown, parentOf)))
                          void navigate(`/w/${ws}`);
                      },
                    })
                  }
                >
                  <Trash2 />
                  {t('sidebar.moveToTrash')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {node.isTemplate && (
              <Button
                variant="ghost"
                size="icon"
                className="size-5"
                onClick={() =>
                  mutations.instantiate.mutate(
                    { id: node.id },
                    {
                      onSuccess: (page) => {
                        toast.success(t('templates.created'));
                        void navigate(`/w/${ws}/p/${page.id}`);
                      },
                    },
                  )
                }
                aria-label={t('templates.use')}
                title={t('templates.use')}
              >
                <FilePlus2 />
              </Button>
            )}
            {!leaf &&
              node.kind !== 'whiteboard' &&
              (node.kind === 'database' ? (
                // A database holds rows only.
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-5"
                  onClick={() => void createPage({ parentId: node.id })}
                  aria-label={t('sidebar.addRow')}
                  title={t('sidebar.addRow')}
                >
                  <Plus />
                </Button>
              ) : (
                <AddPageMenu
                  label={t('sidebar.addSubpage')}
                  onAdd={(kind) => void createPage({ parentId: node.id, kind })}
                />
              ))}
          </div>
        )}
      </div>
      {isOpen &&
        (node.children.length > 0 ? (
          node.children.map((c) => (
            <TreeRow
              key={c.id}
              node={c}
              depth={depth + 1}
              siblings={node.children.map((n) => n.id)}
              {...props}
            />
          ))
        ) : (
          <p
            className="py-1 text-[13px] text-muted-foreground/70"
            style={{ paddingLeft: 30 + (depth + 1) * 14 }}
          >
            {t('sidebar.noPages')}
          </p>
        ))}
    </div>
  );
}
