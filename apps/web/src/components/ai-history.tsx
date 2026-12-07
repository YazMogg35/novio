import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

/** Day label of a conversation: time today, otherwise the date. */
function when(iso: string, language: string): string {
  const date = new Date(iso);
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString(language, { day: 'numeric', month: 'short' });
}

/** Saved conversations of "Demander à mes notes": open, rename, delete. */
export function AiHistory({
  workspaceId,
  currentId,
  onOpen,
  onDeleted,
}: {
  workspaceId: string;
  currentId: string | null;
  onOpen: (id: string) => void;
  /** The conversation on screen was deleted. */
  onDeleted: () => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const list = useQuery({
    queryKey: ['ai-conversations', workspaceId],
    queryFn: () => api.ai.conversations(workspaceId),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['ai-conversations', workspaceId] });
  const rename = useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      api.ai.renameConversation(id, title),
    onSuccess: () => {
      setRenaming(null);
      void refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.ai.deleteConversation(id),
    onSuccess: (_d, id) => {
      if (id === currentId) onDeleted();
      void refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm">
          <History />
          {t('ai.history.title')}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-1">
        {list.data?.length === 0 && (
          <p className="px-3 py-4 text-center text-sm text-muted-foreground">
            {t('ai.history.empty')}
          </p>
        )}
        <ul className="max-h-[60vh] overflow-y-auto" aria-label={t('ai.history.title')}>
          {list.data?.map((c) => (
            <li
              key={c.id}
              className={cn(
                'group flex items-center gap-1 rounded-md pr-1 hover:bg-muted',
                c.id === currentId && 'bg-muted',
              )}
            >
              {renaming?.id === c.id ? (
                <form
                  className="flex-1 p-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (renaming.title.trim()) rename.mutate(renaming);
                  }}
                >
                  <input
                    autoFocus
                    value={renaming.title}
                    onChange={(e) => setRenaming({ id: c.id, title: e.target.value })}
                    onBlur={() => setRenaming(null)}
                    onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)}
                    aria-label={t('ai.history.rename')}
                    className="h-7 w-full rounded border bg-background px-2 text-sm outline-none"
                  />
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm"
                    onClick={() => {
                      setOpen(false);
                      onOpen(c.id);
                    }}
                  >
                    <span className="truncate">{c.title}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                      {when(c.updatedAt, i18n.language)}
                    </span>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-6 opacity-0 group-hover:opacity-100 focus:opacity-100"
                    aria-label={t('ai.history.rename')}
                    title={t('ai.history.rename')}
                    onClick={() => setRenaming({ id: c.id, title: c.title })}
                  >
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-6 opacity-0 group-hover:opacity-100 focus:opacity-100"
                    aria-label={t('ai.history.delete')}
                    title={t('ai.history.delete')}
                    onClick={() => {
                      if (window.confirm(t('ai.history.deleteConfirm', { title: c.title })))
                        remove.mutate(c.id);
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
