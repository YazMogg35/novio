import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { PageSummary } from '@novio/shared';
import { api } from '@/lib/api';
import { usePages } from '@/lib/queries';
import { PageIcon } from './page-icon';

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

/** Renders «« »» markers from the API as <mark>, without injecting HTML. */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/««|»»/);
  return (
    <span className="line-clamp-1 text-xs text-muted-foreground">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <mark
            key={i}
            className="rounded-sm bg-amber-200/70 px-0.5 text-foreground dark:bg-amber-400/30"
          >
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </span>
  );
}

export function SearchDialog({
  workspaceId,
  open,
  onOpenChange,
}: {
  workspaceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const debounced = useDebounced(query.trim(), 150);
  const pages = usePages(workspaceId);
  const results = useQuery({
    queryKey: ['search', workspaceId, debounced],
    queryFn: () => api.pages.search(workspaceId, debounced),
    enabled: open && debounced.length > 0,
    placeholderData: (prev) => prev,
  });
  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const byId = useMemo(() => new Map((pages.data ?? []).map((p) => [p.id, p])), [pages.data]);
  const pathOf = (parentId: string | null) => {
    const names: string[] = [];
    for (let id = parentId, guard = 0; id && guard < 20; guard++) {
      const p: PageSummary | undefined = byId.get(id);
      if (!p) break;
      names.unshift(p.title || t('common.untitled'));
      id = p.parentId;
    }
    return names.join(' / ');
  };
  const recent = useMemo(
    () =>
      [...(pages.data ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8),
    [pages.data],
  );

  const go = (id: string) => {
    onOpenChange(false);
    void navigate(`/w/${workspaceId}/p/${id}`);
  };

  const items = debounced ? (results.data ?? []) : recent.map((p) => ({ ...p, snippet: '' }));
  // Results arrive asynchronously: keep the first one selected so Enter always opens something.
  const [selected, setSelected] = useState('');
  const firstId = items[0]?.id ?? '';
  useEffect(() => setSelected(firstId), [firstId]);
  // Until the results of what is typed have arrived, the list still shows older ones (recent
  // pages, previous query): Enter then waits for the right results instead of opening a stale one.
  const typed = query.trim();
  const upToDate =
    !typed || (typed === debounced && results.isSuccess && !results.isPlaceholderData);
  const [pendingEnter, setPendingEnter] = useState(false);
  useEffect(() => {
    if (!pendingEnter || !upToDate) return;
    setPendingEnter(false);
    if (firstId) go(firstId);
  }, [pendingEnter, upToDate, firstId]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <DialogPrimitive.Content
          className="fixed left-1/2 top-[12vh] z-50 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-2xl"
          aria-describedby={undefined}
        >
          <DialogPrimitive.Title className="sr-only">{t('search.title')}</DialogPrimitive.Title>
          <Command
            shouldFilter={false}
            loop
            value={selected}
            onValueChange={setSelected}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !upToDate) {
                e.preventDefault();
                setPendingEnter(true);
              }
            }}
          >
            <div className="flex items-center gap-2 border-b px-4">
              <Search className="size-4 shrink-0 text-muted-foreground" />
              <Command.Input
                autoFocus
                value={query}
                onValueChange={setQuery}
                placeholder={t('search.placeholder')}
                className="h-12 w-full bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
              />
            </div>
            <Command.List className="max-h-[60vh] overflow-y-auto p-2">
              {debounced && !results.isFetching && items.length === 0 && (
                <Command.Empty className="px-3 py-8 text-center text-sm text-muted-foreground">
                  {t('search.empty')}
                </Command.Empty>
              )}
              <Command.Group
                heading={debounced ? t('search.results') : t('search.recent')}
                className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                {items.map((r) => (
                  <Command.Item
                    key={r.id}
                    value={r.id}
                    onSelect={() => go(r.id)}
                    className="flex cursor-pointer items-start gap-3 rounded-md px-2 py-2 data-[selected=true]:bg-muted"
                  >
                    <PageIcon icon={r.icon} className="mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="truncate text-sm font-medium">
                          {r.title || t('common.untitled')}
                        </span>
                        {r.parentId && (
                          <span className="truncate text-xs text-muted-foreground">
                            {pathOf(r.parentId)}
                          </span>
                        )}
                      </div>
                      {r.snippet && <Snippet text={r.snippet} />}
                    </div>
                  </Command.Item>
                ))}
              </Command.Group>
            </Command.List>
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
