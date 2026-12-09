import { ChevronsRight, CloudOff, Menu } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, useLocation, useParams } from 'react-router';
import { AssistantButton, AssistantPanel } from '@/components/assistant-panel';
import { MeetingRecorderBar } from '@/components/meeting-recorder';
import { PageMenuProvider } from '@/components/page-menu';
import { SearchDialog } from '@/components/search-dialog';
import { TabsBar } from '@/components/tabs-bar';
import { tabs, useTabs } from '@/lib/tabs';
import { WorkspaceContext } from './outlet-context';
import { PageView } from './page-view';
import { Sidebar } from '@/components/sidebar';
import { Button } from '@/components/ui/button';
import { keepOffline } from '@/lib/offline-docs';
import { useFavorites, useWorkspaces } from '@/lib/queries';
import { useOnline } from '@/lib/pwa';
import { useRealtime } from '@/lib/realtime';
import { cn } from '@/lib/utils';

const COLLAPSED_KEY = 'novio-sidebar-collapsed';
const LAST_WS_KEY = 'novio-last-workspace';

export function AppLayout() {
  const { t } = useTranslation();
  const { workspaceId } = useParams();
  const location = useLocation();
  const workspaces = useWorkspaces();
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const online = useOnline();

  // The window never scrolls inside the application (see index.css).
  useEffect(() => {
    document.documentElement.classList.add('novio-app');
    return () => document.documentElement.classList.remove('novio-app');
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  }, [collapsed]);
  useEffect(() => setMobileOpen(false), [location.pathname]);

  useRealtime(workspaceId ?? '');
  const { tabs: tabList, splitPageId } = useTabs();
  const favorites = useFavorites(workspaceId ?? '');
  // Pages open in a tab and favorites stay available offline, even those not displayed yet (the
  // displayed ones are kept by their editor).
  const pageIdOf = (path: string) => /\/p\/([^/?]+)/.exec(path)?.[1];
  const shown = new Set([pageIdOf(location.pathname), splitPageId]);
  const keptIds = [
    ...tabList.map((tab) => pageIdOf(tab.path)),
    splitPageId,
    ...(favorites.data ?? []).map((p) => p.id),
  ]
    .filter((id): id is string => Boolean(id) && !shown.has(id))
    .join(',');
  useEffect(() => {
    if (online && keptIds) keepOffline(keptIds.split(','));
  }, [online, keptIds]);
  // The current location always belongs to the active tab.
  useEffect(() => {
    if (workspaceId) tabs.sync(workspaceId, location.pathname + location.search);
  }, [workspaceId, location.pathname, location.search]);
  if (!workspaces.data) return null;
  let lastWs: string | null = null;
  try {
    lastWs = localStorage.getItem(LAST_WS_KEY);
  } catch {
    /* storage unavailable */
  }
  // Archived workspaces stay reachable by their link, but are never opened by default.
  const active = workspaces.data.filter((w) => !w.archivedAt);
  const fallback = active.find((w) => w.id === lastWs) ?? active[0];
  const workspace =
    workspaces.data.find((w) => w.id === workspaceId) ?? (workspaceId ? undefined : fallback);
  if (!workspace) return fallback ? <Navigate to={`/w/${fallback.id}`} replace /> : null;
  if (!workspaceId) return <Navigate to={`/w/${workspace.id}`} replace />;
  try {
    localStorage.setItem(LAST_WS_KEY, workspace.id);
  } catch {
    /* storage unavailable */
  }

  return (
    <WorkspaceContext value={{ workspace, sidebarCollapsed: collapsed }}>
      <div className="flex h-full print:block print:h-auto">
        {/* Mobile: overlay drawer. Desktop: collapsible column. */}
        <div
          className={cn(
            'fixed inset-0 z-40 bg-black/30 md:hidden',
            mobileOpen ? 'block' : 'hidden',
          )}
          onClick={() => setMobileOpen(false)}
        />
        <div
          className={cn(
            'fixed inset-y-0 left-0 z-50 w-64 border-r border-border/60 transition-transform md:static md:z-auto md:transition-[width] print:hidden',
            mobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0',
            collapsed ? 'md:w-0 md:overflow-hidden md:border-r-0' : 'md:w-60',
          )}
        >
          <Sidebar
            workspace={workspace}
            workspaces={workspaces.data}
            onCollapse={() => (mobileOpen ? setMobileOpen(false) : setCollapsed(true))}
            onSearch={() => setSearchOpen(true)}
          />
        </div>
        <main className="relative flex min-w-0 flex-1 flex-col print:block">
          {!online && (
            <div
              role="status"
              className="flex items-center justify-center gap-2 bg-amber-100 px-3 py-1.5 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200 print:hidden"
            >
              <CloudOff className="size-3.5" />
              {t('offline.banner')}
            </div>
          )}
          {/* Below the offline banner: the buttons placed over the page header stay on it. */}
          <div className="relative flex min-h-0 flex-1 flex-col print:block">
            <div className="absolute left-2 top-2 z-10 flex gap-1 md:top-11 print:hidden">
              <Button
                variant="ghost"
                size="icon"
                className="md:hidden"
                onClick={() => setMobileOpen(true)}
                aria-label={t('sidebar.expand')}
              >
                <Menu />
              </Button>
              {collapsed && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="hidden md:inline-flex"
                  onClick={() => setCollapsed(false)}
                  aria-label={t('sidebar.expand')}
                  title={t('sidebar.expand')}
                >
                  <ChevronsRight />
                </Button>
              )}
            </div>
            <TabsBar workspaceId={workspace.id} member={workspace.role !== 'guest'} />
            <PageMenuProvider workspaceId={workspace.id} canEdit={workspace.role !== 'guest'}>
              <div className="relative flex min-h-0 flex-1 print:block">
                <div className="flex min-w-0 flex-1 flex-col print:block">
                  <Outlet context={{ workspace, sidebarCollapsed: collapsed }} />
                </div>
                {splitPageId && (
                  <div
                    className="hidden w-1/2 min-w-0 flex-col border-l md:flex print:hidden"
                    data-testid="split-view"
                  >
                    <PageView key={splitPageId} pageId={splitPageId} secondary />
                  </div>
                )}
              </div>
            </PageMenuProvider>
          </div>
        </main>
        <AssistantPanel workspaceId={workspace.id} />
        <AssistantButton />
        <MeetingRecorderBar />
        <SearchDialog workspaceId={workspace.id} open={searchOpen} onOpenChange={setSearchOpen} />
      </div>
    </WorkspaceContext>
  );
}
