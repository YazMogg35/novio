import { useQueryClient } from '@tanstack/react-query';
import { AppWindow, Columns2, Copy, FolderInput, Star, Trash2 } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useAssistant } from '@/lib/assistant';
import { useFavorites, usePageMutations, usePages } from '@/lib/queries';
import { tabs } from '@/lib/tabs';
import { trashWithUndo } from '@/lib/trash';
import { isInSubtree } from '@/lib/tree-dnd';
import { MoveDialog } from './move-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

type OpenMenu = (event: MouseEvent, pageId: string) => void;

const PageMenuContext = createContext<OpenMenu | null>(null);

/**
 * Right click on a page in a list (home, all pages, databases): returns the handler to put on the
 * element, or undefined outside the app (public pages, editor embedded in the mobile app).
 */
export function usePageContextMenu() {
  const open = useContext(PageMenuContext);
  return open ? (pageId: string) => (event: MouseEvent) => open(event, pageId) : undefined;
}

/** Shows the page actions where the user right-clicks, instead of the browser's menu. */
export function PageMenuProvider({
  workspaceId,
  canEdit,
  children,
}: {
  workspaceId: string;
  canEdit: boolean;
  children: ReactNode;
}) {
  const [target, setTarget] = useState<{ id: string; x: number; y: number } | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const open = useCallback<OpenMenu>(
    (event, pageId) => {
      if (!canEdit) return;
      // Text being edited (a table cell…) keeps the browser's menu: copy, paste, spelling.
      if ((event.target as HTMLElement).closest('input, textarea, select, [contenteditable]'))
        return;
      event.preventDefault();
      setTarget({ id: pageId, x: event.clientX, y: event.clientY });
    },
    [canEdit],
  );
  const pages = usePages(workspaceId);
  const movingPage = moving ? pages.data?.find((p) => p.id === moving) : undefined;

  return (
    <PageMenuContext.Provider value={open}>
      {children}
      {target && (
        <PageMenu
          key={`${target.id}-${target.x}-${target.y}`}
          workspaceId={workspaceId}
          pageId={target.id}
          x={target.x}
          y={target.y}
          onMove={() => setMoving(target.id)}
          onClose={() => setTarget(null)}
        />
      )}
      {movingPage && (
        <MoveDialog
          page={movingPage}
          open
          onOpenChange={(o) => !o && setMoving(null)}
          allowRoot={canEdit}
        />
      )}
    </PageMenuContext.Provider>
  );
}

function PageMenu({
  workspaceId,
  pageId,
  x,
  y,
  onMove,
  onClose,
}: {
  workspaceId: string;
  pageId: string;
  x: number;
  y: number;
  onMove: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const mutations = usePageMutations(workspaceId);
  const pages = usePages(workspaceId);
  const favorites = useFavorites(workspaceId);
  const shownPageId = useAssistant().page?.id;
  const page = pages.data?.find((p) => p.id === pageId);
  const isFavorite = Boolean(favorites.data?.some((f) => f.id === pageId));
  const title = page?.title ?? '';
  // Database rows are listed by their database, not by the pages list.
  const refreshRows = () => void qc.invalidateQueries({ queryKey: ['database-rows'] });
  const parentOf = (id: string) => pages.data?.find((p) => p.id === id)?.parentId;

  return (
    <DropdownMenu open onOpenChange={(o) => !o && onClose()}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="fixed size-0" style={{ left: x, top: y }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={0}>
        <DropdownMenuItem
          onSelect={() => void navigate(tabs.open(`/w/${workspaceId}/p/${pageId}`).path)}
        >
          <AppWindow />
          {t('tabs.openInNewTab')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => tabs.split(pageId)} className="hidden md:flex">
          <Columns2 />
          {t('tabs.openSide')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => mutations.favorite.mutate({ id: pageId, on: !isFavorite })}
        >
          <Star />
          {isFavorite ? t('sidebar.removeFavorite') : t('sidebar.addFavorite')}
        </DropdownMenuItem>
        {page && page.kind !== 'db_row' && (
          <DropdownMenuItem onSelect={onMove}>
            <FolderInput />
            {t('move.action')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() => mutations.duplicate.mutate(pageId, { onSuccess: refreshRows })}
        >
          <Copy />
          {t('sidebar.duplicate')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          destructive
          onSelect={() =>
            trashWithUndo(mutations, pageId, {
              title,
              leave: () => {
                refreshRows();
                // The page shown on the side (or one of its sub-pages) went to the trash.
                if (
                  shownPageId &&
                  (shownPageId === pageId || isInSubtree(pageId, shownPageId, parentOf))
                )
                  void navigate(`/w/${workspaceId}`);
              },
            })
          }
        >
          <Trash2 />
          {t('sidebar.moveToTrash')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
