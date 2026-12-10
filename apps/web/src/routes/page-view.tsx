import {
  FileDown,
  FileUp,
  FolderInput,
  History,
  MessageSquare,
  Copy,
  FilePlus2,
  ImagePlus,
  LayoutTemplate,
  ListTree,
  Lock,
  LockOpen,
  MoreHorizontal,
  Printer,
  SmilePlus,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { Backlinks } from '@/components/backlinks';
import { ExportDialog } from '@/components/export-dialog';
import { FolderView } from '@/components/folder-view';
import { ImportDialog } from '@/components/import-dialog';
import { PageProperties } from '@/components/page-properties';
import { api } from '@/lib/api';
import { assistant } from '@/lib/assistant';
import { useAuth } from '@/lib/auth';
import { tabs } from '@/lib/tabs';
import { trashWithUndo } from '@/lib/trash';
import { MoveDialog } from '@/components/move-dialog';
import { ShareDialog } from '@/components/share-dialog';
import type { PresenceUser } from '@/components/editor/page-editor';
import { SyncIndicator } from '@/components/sync-indicator';
import { VersionHistoryDialog } from '@/components/version-history';
import { EmojiPicker } from '@/components/emoji-picker';
import { PageCover, useCoverUpload } from '@/components/page-cover';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { usePage, usePageMutations } from '@/lib/queries';
import { cn } from '@/lib/utils';
import type { Page } from '@novio/shared';
import { useWorkspaceContext } from './outlet-context';
import { useQueryClient } from '@tanstack/react-query';
import { defaultWidth, PAGE_WIDTHS, pageWidthClass, pageWidthOf } from '@/lib/page-width';
import { setWhiteboardAssetPath } from '@/lib/whiteboard-assets';

const PageEditor = lazy(() => import('@/components/editor/page-editor'));
const Whiteboard = lazy(() => {
  setWhiteboardAssetPath();
  return import('@/components/whiteboard/whiteboard');
});
const DatabaseView = lazy(() => import('@/components/database/database-view'));
const RowProperties = lazy(() => import('@/components/database/row-properties'));
const PageInfo = lazy(() => import('@/components/database/page-info'));

export function PageView({
  pageId: fixedId,
  secondary = false,
}: {
  pageId?: string;
  /** Shown on the right of the split view. */
  secondary?: boolean;
} = {}) {
  const { t } = useTranslation();
  const params = useParams();
  const pageId = fixedId ?? params.pageId ?? '';
  const { workspace, sidebarCollapsed } = useWorkspaceContext();
  const { user } = useAuth();
  const page = usePage(pageId);
  const pageMutations = usePageMutations(workspace.id);
  const { favorite, update, instantiate } = pageMutations;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [serverReadOnly, setServerReadOnly] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [presence, setPresence] = useState<PresenceUser[]>([]);
  const [showComments, setShowComments] = useState(false);

  // The assistant panel works on the page shown here (conversation context, outline).
  const pageTitle = page.data?.title;
  useEffect(() => {
    if (pageTitle === undefined || secondary) return;
    assistant.setPage({ id: pageId, title: pageTitle });
  }, [pageId, pageTitle, secondary]);
  useEffect(() => () => assistant.clearPage(pageId), [pageId]);
  // Opening a page is noted for the library ("Récentes", last visit).
  const loaded = page.data !== undefined;
  useEffect(() => {
    if (!loaded || !navigator.onLine) return;
    void api.pages
      .visit(pageId)
      .then(() => queryClient.invalidateQueries({ queryKey: ['library', workspace.id, 'recent'] }))
      .catch(() => {});
  }, [pageId, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (secondary) return;
    document.title = page.data
      ? `${page.data.icon ? `${page.data.icon} ` : ''}${page.data.title || t('common.untitled')} · Novio`
      : 'Novio';
  }, [page.data, t, secondary]);

  if (page.isError) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        {t('page.notFound')}
      </div>
    );
  }
  if (!page.data) return null;
  const p = page.data;
  const isMember = workspace.role !== 'guest';
  const hasEdit = p.access === 'edit';
  // Content edits: edit access and not locked (the server enforces the same rules).
  const editable = hasEdit && !p.locked;
  const isDatabase = p.kind === 'database';
  const isFolder = p.kind === 'folder';
  const isWhiteboard = p.kind === 'whiteboard';
  // Folders and databases have no document of their own; a whiteboard has no outline.
  const hasDocument = !isDatabase && !isFolder && !isWhiteboard;

  return (
    <div className="flex flex-1 flex-col overflow-hidden print:overflow-visible">
      <header
        className={cn(
          'flex h-11 shrink-0 items-center gap-2 px-3 print:hidden',
          secondary ? 'pl-3' : 'pl-12',
          !sidebarCollapsed && 'md:pl-3',
        )}
      >
        <nav
          className="flex min-w-0 flex-1 items-center gap-1 text-sm text-muted-foreground"
          aria-label={t('common.breadcrumb')}
        >
          {[...p.breadcrumb, { id: p.id, title: p.title, icon: p.icon }].map((crumb, i, all) => (
            <span key={crumb.id} className="flex min-w-0 items-center gap-1">
              <Link
                to={`/w/${workspace.id}/p/${crumb.id}`}
                className={cn(
                  'flex min-w-0 items-center gap-1 rounded px-1 py-0.5 hover:bg-muted',
                  i === all.length - 1 && 'text-foreground',
                )}
              >
                {crumb.icon && <span>{crumb.icon}</span>}
                <span className="max-w-40 truncate">{crumb.title || t('common.untitled')}</span>
              </Link>
              {i < all.length - 1 && <span className="opacity-50">/</span>}
            </span>
          ))}
        </nav>
        {p.locked && (
          <span
            className="flex items-center gap-1 rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground"
            title={t('lock.lockedHint')}
          >
            <Lock className="size-3.5" /> {t('lock.locked')}
          </span>
        )}
        {!hasEdit && (
          <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {t('page.readOnly')}
          </span>
        )}
        {p.isTemplate && (
          <Button
            size="sm"
            onClick={() =>
              instantiate.mutate(
                { id: p.id },
                { onSuccess: (created) => void navigate(`/w/${workspace.id}/p/${created.id}`) },
              )
            }
          >
            <FilePlus2 />
            {t('templates.use')}
          </Button>
        )}
        {presence.length > 0 && (
          <div
            className="flex -space-x-1.5"
            title={t('presence.viewing', { names: presence.map((u) => u.name).join(', ') })}
            data-testid="presence"
          >
            {presence.slice(0, 5).map((u) => (
              <span
                key={u.userId}
                className="flex size-7 items-center justify-center rounded-full text-xs font-semibold text-white ring-2 ring-background"
                style={{ background: u.color }}
                aria-label={u.name}
              >
                {u.name.charAt(0).toUpperCase()}
              </span>
            ))}
          </div>
        )}
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            'hidden lg:inline-flex',
            showComments && 'bg-muted',
            (isDatabase || isWhiteboard) && 'lg:hidden',
          )}
          onClick={() => setShowComments((v) => !v)}
          aria-pressed={showComments}
          aria-label={showComments ? t('comments.hide') : t('comments.show')}
          title={showComments ? t('comments.hide') : t('comments.show')}
        >
          <MessageSquare />
        </Button>
        {hasDocument && (
          <Button
            variant="ghost"
            size="icon"
            onClick={() => assistant.toggle('outline')}
            aria-label={t('assistant.outline')}
            title={t('assistant.outline')}
          >
            <ListTree />
          </Button>
        )}
        {isMember && hasEdit && <ShareDialog page={p} />}
        <SyncIndicator />
        <Button
          variant="ghost"
          size="icon"
          onClick={() => favorite.mutate({ id: p.id, on: !p.isFavorite })}
          aria-label={p.isFavorite ? t('sidebar.removeFavorite') : t('sidebar.addFavorite')}
          title={p.isFavorite ? t('sidebar.removeFavorite') : t('sidebar.addFavorite')}
        >
          <Star className={cn(p.isFavorite && 'fill-amber-400 text-amber-400')} />
        </Button>
        {
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label={t('common.options')}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {hasEdit && (
                <DropdownMenuItem
                  onSelect={() => update.mutate({ id: p.id, body: { locked: !p.locked } })}
                >
                  {p.locked ? <LockOpen /> : <Lock />}
                  {p.locked ? t('lock.unlock') : t('lock.lock')}
                </DropdownMenuItem>
              )}
              {editable && isMember && !isFolder && (
                <DropdownMenuItem
                  onSelect={() => update.mutate({ id: p.id, body: { isTemplate: !p.isTemplate } })}
                >
                  <LayoutTemplate />
                  {p.isTemplate ? t('templates.unmake') : t('templates.make')}
                </DropdownMenuItem>
              )}
              {hasEdit && p.kind !== 'db_row' && (
                <DropdownMenuItem onSelect={() => setMoveOpen(true)}>
                  <FolderInput />
                  {t('move.action')}
                </DropdownMenuItem>
              )}
              {editable && (
                <DropdownMenuItem onSelect={() => setImportOpen(true)}>
                  <FileUp />
                  {t('importer.here')}
                </DropdownMenuItem>
              )}
              {hasEdit && (
                <DropdownMenuItem
                  onSelect={() =>
                    pageMutations.duplicate.mutate(p.id, {
                      onSuccess: (copy) =>
                        secondary
                          ? tabs.split(copy.id)
                          : void navigate(`/w/${workspace.id}/p/${copy.id}`),
                    })
                  }
                >
                  <Copy />
                  {t('sidebar.duplicate')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setExportOpen(true)}>
                <FileDown />
                {t('exporter.page')}
              </DropdownMenuItem>
              {(hasDocument || isWhiteboard) && (
                <DropdownMenuItem onSelect={() => setHistoryOpen(true)}>
                  <History />
                  {t('versions.action')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setTimeout(() => window.print(), 50)}>
                <Printer />
                {t('print.action')}
              </DropdownMenuItem>
              {hasEdit && (
                <DropdownMenuItem
                  destructive
                  onSelect={() =>
                    trashWithUndo(pageMutations, p.id, {
                      title: p.title,
                      leave: () =>
                        secondary
                          ? tabs.split(null)
                          : void navigate(
                              p.parentId
                                ? `/w/${workspace.id}/p/${p.parentId}`
                                : `/w/${workspace.id}`,
                            ),
                    })
                  }
                >
                  <Trash2 />
                  {t('sidebar.moveToTrash')}
                </DropdownMenuItem>
              )}
              {editable && !isWhiteboard && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                    {t('page.width.title')}
                  </DropdownMenuLabel>
                  {([null, ...PAGE_WIDTHS] as const).map((width) => {
                    const current = (p.width ?? (p.fullWidth ? 'full' : null)) === width;
                    return (
                      <DropdownMenuItem
                        key={width ?? 'default'}
                        onSelect={() => update.mutate({ id: p.id, body: { width } })}
                        aria-checked={current}
                        role="menuitemradio"
                      >
                        <span
                          className={cn(
                            'flex size-4 items-center justify-center rounded-full border',
                            current && 'border-primary',
                          )}
                        >
                          {current && <span className="size-2 rounded-full bg-primary" />}
                        </span>
                        {width
                          ? t(`page.width.${width}`)
                          : t('page.width.default', {
                              width: t(`page.width.${defaultWidth(user?.preferences.editor)}`),
                            })}
                      </DropdownMenuItem>
                    );
                  })}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        }
        {secondary && (
          <Button
            variant="ghost"
            size="icon"
            onClick={() => tabs.split(null)}
            aria-label={t('tabs.closeSplit')}
            title={t('tabs.closeSplit')}
          >
            <X />
          </Button>
        )}
      </header>

      {isWhiteboard && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="px-4 pb-2 md:px-6">
            <PageHeader key={p.id} page={p} canEdit={editable} compact />
          </div>
          <div className="min-h-0 flex-1 border-t">
            <Suspense fallback={null}>
              <Whiteboard
                key={p.id}
                pageId={p.id}
                workspaceId={workspace.id}
                readOnly={!editable || serverReadOnly}
                onReadOnlyScope={setServerReadOnly}
                onPresence={setPresence}
              />
            </Suspense>
          </div>
        </div>
      )}
      <div
        className={cn('flex-1 overflow-y-auto print:overflow-visible', isWhiteboard && 'hidden')}
      >
        <PageCover page={p} canEdit={editable} />
        <div
          className={cn(
            'mx-auto px-6 pb-40 md:px-24',
            pageWidthClass(pageWidthOf(p, user?.preferences.editor), showComments || isDatabase),
            p.coverFileId ? (p.icon ? '-mt-10' : 'pt-8') : 'pt-16',
          )}
        >
          {!isWhiteboard && <PageHeader key={p.id} page={p} canEdit={editable} />}
          <PageProperties properties={p.properties} />
          {p.kind !== 'db_row' && (
            <Suspense fallback={null}>
              <PageInfo page={p} editable={editable} canEditSchema={isMember} />
            </Suspense>
          )}
          {p.kind === 'db_row' && p.parentId && (
            <Suspense fallback={null}>
              <RowProperties page={p} editable={editable} />
            </Suspense>
          )}
          <Backlinks pageId={p.id} workspaceId={workspace.id} />
          <ImportDialog
            workspaceId={workspace.id}
            parent={{ id: p.id, title: p.title }}
            allowShared={isMember}
            open={importOpen}
            onOpenChange={setImportOpen}
          />
          <ExportDialog
            open={exportOpen}
            onOpenChange={setExportOpen}
            withSubpagesOption
            start={(includeSubpages) => api.jobs.exportPage(p.id, includeSubpages)}
          />
          <MoveDialog page={p} open={moveOpen} onOpenChange={setMoveOpen} allowRoot={isMember} />
          {historyOpen && (
            <VersionHistoryDialog
              page={p}
              open={historyOpen}
              onOpenChange={setHistoryOpen}
              canRestore={editable}
            />
          )}
          {isFolder ? (
            <FolderView page={p} editable={editable} />
          ) : isDatabase ? (
            <Suspense fallback={null}>
              <DatabaseView
                key={p.id}
                databaseId={p.id}
                workspaceId={workspace.id}
                editable={editable}
              />
            </Suspense>
          ) : isWhiteboard ? null : (
            <div className="mt-2">
              <Suspense fallback={null}>
                <PageEditor
                  key={p.id}
                  pageId={p.id}
                  workspaceId={workspace.id}
                  readOnly={!editable || serverReadOnly}
                  onReadOnlyScope={setServerReadOnly}
                  onPresence={setPresence}
                  showComments={showComments}
                />
              </Suspense>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Title being typed, kept in the tab (sessionStorage) until the server has it. */
const unsavedTitle = {
  key: (pageId: string) => `novio-unsaved-title:${pageId}`,
  read(pageId: string): string | null {
    try {
      return sessionStorage.getItem(this.key(pageId));
    } catch {
      return null;
    }
  },
  write(pageId: string, value: string) {
    try {
      sessionStorage.setItem(this.key(pageId), value);
    } catch {
      /* storage unavailable */
    }
  },
  /** Forgets the value once saved, unless something newer was typed meanwhile. */
  clear(pageId: string, saved: string) {
    try {
      if (sessionStorage.getItem(this.key(pageId)) === saved)
        sessionStorage.removeItem(this.key(pageId));
    } catch {
      /* storage unavailable */
    }
  },
};

function PageHeader({
  page: p,
  canEdit,
  compact = false,
}: {
  page: Page;
  canEdit: boolean;
  /** One line above a whiteboard: small icon and title, no cover. */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const { update } = usePageMutations(p.workspaceId);
  const [title, setTitle] = useState(() => unsavedTitle.read(p.id) ?? p.title);
  const [pickerOpen, setPickerOpen] = useState(false);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cover = useCoverUpload(p);

  useEffect(() => {
    const el = titleRef.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [title]);
  const pendingTitle = useRef<string | null>(null);
  // A title typed just before a reload or a crash may not have reached the server (a request sent
  // while the page unloads can be dropped): it is kept in the tab and sent again on the next load.
  useEffect(() => {
    const unsaved = unsavedTitle.read(p.id);
    if (unsaved === null) return;
    if (unsaved === p.title) return unsavedTitle.clear(p.id, unsaved);
    pendingTitle.current = unsaved;
    update.mutate(
      { id: p.id, body: { title: unsaved } },
      {
        onSuccess: () => {
          if (pendingTitle.current === unsaved) pendingTitle.current = null;
          unsavedTitle.clear(p.id, unsaved);
        },
      },
    );
  }, [p.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Closing or reloading the tab right after typing: send the pending title at once.
  useEffect(() => {
    const flush = () => {
      if (pendingTitle.current === null) return;
      clearTimeout(saveTimer.current);
      const value = pendingTitle.current;
      pendingTitle.current = null;
      void api.pages.update(p.id, { title: value }, { keepalive: true }).catch(() => {});
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [p.id]);
  // Renamed elsewhere (another person, a meeting summary…): show it unless the user is typing.
  const [shownTitle, setShownTitle] = useState(p.title);
  if (p.title !== shownTitle) {
    setShownTitle(p.title);
    if (pendingTitle.current === null) setTitle(p.title);
  }
  // Flush a pending title change when leaving the page instead of dropping it.
  useEffect(
    () => () => {
      clearTimeout(saveTimer.current);
      if (pendingTitle.current !== null) {
        update.mutate({ id: p.id, body: { title: pendingTitle.current } });
      }
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const onTitleChange = (value: string) => {
    setTitle(value);
    clearTimeout(saveTimer.current);
    pendingTitle.current = value;
    unsavedTitle.write(p.id, value);
    saveTimer.current = setTimeout(() => {
      pendingTitle.current = null;
      update.mutate(
        { id: p.id, body: { title: value } },
        { onSuccess: () => unsavedTitle.clear(p.id, value) },
      );
    }, 400);
  };
  const setIcon = (icon: string | null) => {
    setPickerOpen(false);
    update.mutate({ id: p.id, body: { icon } });
  };

  const picker = (
    <PopoverContent align="start" className="border-0 bg-transparent p-0 shadow-none">
      <EmojiPicker onSelect={setIcon} />
      {p.icon && (
        <Button variant="secondary" size="sm" className="mt-1 w-full" onClick={() => setIcon(null)}>
          {t('page.removeIcon')}
        </Button>
      )}
    </PopoverContent>
  );

  return (
    <div className={cn('group/title relative', compact && 'flex items-center gap-2')}>
      {p.icon &&
        (canEdit ? (
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger asChild>
              <button
                className={cn(
                  'relative rounded-md p-1 leading-none hover:bg-muted',
                  compact ? 'text-2xl' : 'mb-2 text-[72px]',
                )}
                aria-label={t('page.changeIcon')}
              >
                {p.icon}
              </button>
            </PopoverTrigger>
            {picker}
          </Popover>
        ) : (
          <div className={cn('leading-none', compact ? 'text-2xl' : 'mb-2 text-[72px]')}>
            {p.icon}
          </div>
        ))}
      {canEdit && !compact && (
        <div className="mb-1 flex h-7 gap-1 text-sm text-muted-foreground opacity-0 transition-opacity focus-within:opacity-100 group-hover/title:opacity-100">
          {!p.icon && (
            <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
              <PopoverTrigger asChild>
                <button className="flex items-center gap-1.5 rounded-md px-2 hover:bg-muted">
                  <SmilePlus className="size-4" /> {t('page.addIcon')}
                </button>
              </PopoverTrigger>
              {picker}
            </Popover>
          )}
          {!p.coverFileId && (
            <button
              className="flex items-center gap-1.5 rounded-md px-2 hover:bg-muted"
              onClick={cover.open}
            >
              <ImagePlus className="size-4" /> {t('cover.add')}
            </button>
          )}
          {cover.element}
        </div>
      )}
      <textarea
        ref={titleRef}
        rows={1}
        value={title}
        readOnly={!canEdit}
        onChange={(e) => onTitleChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            // Jump into the editor, like Notion.
            document.querySelector<HTMLElement>('.novio-editor [contenteditable="true"]')?.focus();
          }
        }}
        placeholder={t('page.titlePlaceholder')}
        aria-label={t('page.titlePlaceholder')}
        className={cn(
          'w-full resize-none overflow-hidden bg-transparent font-bold leading-tight tracking-tight outline-none placeholder:text-muted-foreground/40',
          compact ? 'text-xl' : 'text-[40px]',
        )}
      />
    </div>
  );
}
