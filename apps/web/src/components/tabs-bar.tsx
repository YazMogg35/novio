import { TAGS_PROPERTY } from '@novio/shared';
import { Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useCollections, usePageProperties } from '@/lib/page-properties';
import { usePages } from '@/lib/queries';
import { tabs, useTabs } from '@/lib/tabs';
import { cn } from '@/lib/utils';
import { PageIcon } from './page-icon';

/** Title of what a tab shows, from its path. */
function useTabTitle(workspaceId: string, member: boolean) {
  const { t } = useTranslation();
  const pages = usePages(workspaceId);
  const props = usePageProperties(workspaceId);
  // Collections are for members only (guests would get 403).
  const collections = useCollections(workspaceId, member);
  return (path: string): { title: string; icon: string | null; kind?: string } => {
    const rest = path.split('?')[0]!.replace(`/w/${workspaceId}`, '');
    const [, section, id] = rest.split('/');
    switch (section) {
      case 'p': {
        const p = pages.data?.find((x) => x.id === id);
        return { title: p?.title || t('common.untitled'), icon: p?.icon ?? null, kind: p?.kind };
      }
      case 'journal':
        return { title: t('journal.title'), icon: '📅' };
      case 'all':
        return { title: t('allPages.title'), icon: '🗂️' };
      case 'trash':
        return { title: t('sidebar.trash'), icon: '🗑️' };
      case 'ai':
        return { title: t('ai.ask.title'), icon: '✨' };
      case 'tags': {
        const tag = props.data?.properties
          .find((p) => p.id === TAGS_PROPERTY)
          ?.options?.find((o) => o.id === id);
        return { title: tag?.name ?? t('tags.title'), icon: '#' };
      }
      case 'collections':
        return {
          title: collections.data?.find((c) => c.id === id)?.name ?? t('collections.title'),
          icon: '🔖',
        };
      default:
        return { title: t('sidebar.home'), icon: '🏠' };
    }
  };
}

/** In-app tabs (desktop). */
export function TabsBar({ workspaceId, member }: { workspaceId: string; member: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { tabs: list, activeId } = useTabs();
  const titleOf = useTabTitle(workspaceId, member);
  const close = (id: string) => {
    const next = tabs.close(id);
    if (next) void navigate(next.path);
  };
  return (
    <div
      role="tablist"
      aria-label={t('tabs.label')}
      className="hidden h-9 shrink-0 items-end gap-0.5 overflow-x-auto border-b bg-sidebar/60 px-2 md:flex print:hidden"
    >
      {list.map((tab) => {
        const { title, icon, kind } = titleOf(tab.path);
        const active = tab.id === activeId;
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            tabIndex={0}
            title={title}
            onClick={() => {
              tabs.activate(tab.id);
              void navigate(tab.path);
            }}
            onAuxClick={(e) => e.button === 1 && list.length > 1 && close(tab.id)}
            onKeyDown={(e) => e.key === 'Enter' && (tabs.activate(tab.id), void navigate(tab.path))}
            className={cn(
              'group flex h-8 w-44 min-w-24 cursor-pointer items-center gap-1.5 rounded-t-md border border-b-0 px-2 text-xs',
              active
                ? 'bg-background'
                : 'border-transparent text-muted-foreground hover:bg-muted/60',
            )}
          >
            <PageIcon icon={icon} kind={kind} className="size-4 text-sm" />
            <span className="min-w-0 flex-1 truncate">{title}</span>
            {list.length > 1 && (
              <button
                type="button"
                aria-label={t('tabs.close', { title })}
                onClick={(e) => {
                  e.stopPropagation();
                  close(tab.id);
                }}
                className="rounded p-0.5 opacity-0 hover:bg-muted group-hover:opacity-100"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        );
      })}
      <button
        type="button"
        aria-label={t('tabs.new')}
        title={t('tabs.new')}
        onClick={() => void navigate(tabs.open(`/w/${workspaceId}`).path)}
        className="mb-1 rounded p-1 text-muted-foreground hover:bg-muted"
      >
        <Plus className="size-4" />
      </button>
    </div>
  );
}
