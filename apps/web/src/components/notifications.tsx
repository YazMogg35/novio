import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { PageIcon } from './page-icon';

/** Sidebar entry with unread badge and the list of mentions / shares (updated live). */
export function NotificationsButton({ workspaceId }: { workspaceId: string }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const key = ['notifications', workspaceId];
  const notifications = useQuery({
    queryKey: key,
    queryFn: () => api.notifications.list(workspaceId),
    // Live updates arrive over SSE; this is only a safety net.
    refetchInterval: 5 * 60_000,
  });
  const markRead = useMutation({
    mutationFn: (ids?: string[]) => api.notifications.markRead(workspaceId, ids),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const unread = notifications.data?.unread ?? 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className="flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-sidebar-hover [&_svg]:size-[18px]">
          <Bell />
          <span className="flex-1 text-left">{t('notifications.title')}</span>
          {unread > 0 && (
            <span
              className="rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground"
              data-testid="unread-count"
            >
              {unread}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="right" className="w-80 p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <span className="text-sm font-semibold">{t('notifications.title')}</span>
          {unread > 0 && (
            <Button variant="ghost" size="sm" onClick={() => markRead.mutate(undefined)}>
              {t('notifications.markAll')}
            </Button>
          )}
        </div>
        <ul className="max-h-96 overflow-y-auto p-1">
          {notifications.data?.items.length === 0 && (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">
              {t('notifications.empty')}
            </li>
          )}
          {notifications.data?.items.map((n) => (
            <li key={n.id}>
              <button
                className={cn(
                  'flex w-full items-start gap-2 rounded-md px-2 py-2 text-left hover:bg-muted',
                  !n.read && 'bg-accent/50',
                )}
                onClick={() => {
                  if (!n.read) markRead.mutate([n.id]);
                  setOpen(false);
                  if (n.page) void navigate(`/w/${workspaceId}/p/${n.page.id}`);
                }}
              >
                <PageIcon icon={n.page?.icon ?? null} className="mt-0.5" />
                <span className="min-w-0 flex-1 text-sm">
                  {t(`notifications.${n.type}`, {
                    actor: n.actor?.name ?? t('notifications.someone'),
                  })}{' '}
                  <span className="font-medium">
                    {n.page ? n.page.title || t('common.untitled') : t('notifications.deletedPage')}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {new Date(n.createdAt).toLocaleString(i18n.language)}
                  </span>
                </span>
                {!n.read && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" />}
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
