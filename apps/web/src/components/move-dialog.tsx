import { Command } from 'cmdk';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { Lock, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import type { MovePageBody, PageSummary } from '@novio/shared';
import { usePageMutations, usePages } from '@/lib/queries';
import { isInSubtree } from '@/lib/tree-dnd';
import { PageIcon } from './page-icon';

const itemClass =
  'flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm data-[selected=true]:bg-muted';
const groupClass =
  '[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted-foreground';

/** "Move to…" picker: the touch-friendly alternative to drag and drop in the sidebar. */
export function MoveDialog({
  page,
  open,
  onOpenChange,
  allowRoot,
}: {
  page: Pick<PageSummary, 'id' | 'title' | 'workspaceId' | 'parentId'>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Guests cannot move pages to the top level. */
  allowRoot: boolean;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const pages = usePages(page.workspaceId);
  const { move } = usePageMutations(page.workspaceId);

  const candidates = useMemo(() => {
    const all = pages.data ?? [];
    const parentOf = new Map(all.map((p) => [p.id, p.parentId]));
    const q = query.trim().toLowerCase();
    return all.filter(
      (p) =>
        !p.isTemplate &&
        (p.kind === 'page' || p.kind === 'folder') &&
        p.id !== page.parentId &&
        !isInSubtree(page.id, p.id, (id) => parentOf.get(id)) &&
        (p.title || t('common.untitled')).toLowerCase().includes(q),
    );
  }, [pages.data, page.id, page.parentId, query, t]);

  const submit = (body: MovePageBody) => {
    move.mutate(
      { id: page.id, body },
      {
        onSuccess: () => {
          toast.success(t('move.done'));
          onOpenChange(false);
        },
      },
    );
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-[12vh] z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-2xl"
        >
          <DialogPrimitive.Title className="border-b px-4 py-3 text-sm font-semibold">
            {t('move.title', { title: page.title || t('common.untitled') })}
          </DialogPrimitive.Title>
          <Command shouldFilter={false} loop>
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder={t('move.search')}
              className="h-11 w-full border-b bg-transparent px-4 text-sm outline-none placeholder:text-muted-foreground"
            />
            <Command.List className="max-h-[50vh] overflow-y-auto p-2">
              {allowRoot && !query && (
                <Command.Group heading={t('move.sections')} className={groupClass}>
                  <Command.Item
                    value="root-private"
                    className={itemClass}
                    onSelect={() => submit({ parentId: null, visibility: 'private' })}
                  >
                    <Lock className="size-4 text-muted-foreground" />
                    {t('move.rootPrivate')}
                  </Command.Item>
                  <Command.Item
                    value="root-workspace"
                    className={itemClass}
                    onSelect={() => submit({ parentId: null, visibility: 'workspace' })}
                  >
                    <Users className="size-4 text-muted-foreground" />
                    {t('move.rootShared')}
                  </Command.Item>
                </Command.Group>
              )}
              <Command.Group heading={t('move.pages')} className={groupClass}>
                {candidates.slice(0, 50).map((p) => (
                  <Command.Item
                    key={p.id}
                    value={p.id}
                    className={itemClass}
                    onSelect={() => submit({ parentId: p.id })}
                  >
                    <PageIcon icon={p.icon} kind={p.kind} />
                    <span className="truncate">{p.title || t('common.untitled')}</span>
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
