import { useMutationState } from '@tanstack/react-query';
import { CloudCheck, CloudOff, LoaderCircle, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useOnline } from '@/lib/pwa';
import { syncState, useSyncSnapshot, type SyncState } from '@/lib/sync-status';
import { cn } from '@/lib/utils';

const STYLE: Record<SyncState, { icon: typeof CloudCheck; className: string; spin?: boolean }> = {
  synced: { icon: CloudCheck, className: 'text-emerald-600 dark:text-emerald-400' },
  syncing: { icon: RefreshCw, className: 'text-sky-600 dark:text-sky-400', spin: true },
  connecting: { icon: LoaderCircle, className: 'text-muted-foreground', spin: true },
  offline: { icon: CloudOff, className: 'text-amber-600 dark:text-amber-400' },
};

/** Connection and sync state at the top of a page; details in a popover. */
export function SyncIndicator() {
  const { t, i18n } = useTranslation();
  const online = useOnline();
  const sync = useSyncSnapshot();
  // Changes made through the API (title, icon, properties…), paused while offline.
  const pending = useMutationState({ filters: { status: 'pending' } }).length;
  const state = syncState(sync, online, pending);
  const { icon: Icon, className, spin } = STYLE[state];
  const pageUnsynced = sync.docs.some((d) => d.unsynced > 0);
  const time = (ms: number) =>
    new Intl.DateTimeFormat(i18n.language, { timeStyle: 'short' }).format(ms);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            'flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium hover:bg-muted',
            className,
          )}
          aria-label={t(`sync.${state}`)}
          title={t(`sync.${state}`)}
          data-testid="sync-indicator"
          data-state={state}
        >
          <Icon className={cn('size-4', spin && 'animate-spin [animation-duration:2s]')} />
          <span className="hidden sm:inline">{t(`sync.${state}`)}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 max-w-[calc(100vw-1rem)] space-y-2 p-3 text-sm">
        <p className={cn('flex items-center gap-2 font-medium', className)}>
          <Icon className="size-4" />
          {t(`sync.${state}`)}
        </p>
        <p className="text-muted-foreground">{t(`sync.detail.${state}`)}</p>
        {(pageUnsynced || pending > 0) && (
          <ul className="list-disc pl-5 text-muted-foreground">
            {pageUnsynced && <li>{t('sync.pagePending')}</li>}
            {pending > 0 && <li>{t('sync.changesPending', { count: pending })}</li>}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">
          {sync.lastSyncedAt
            ? t('sync.lastSynced', { time: time(sync.lastSyncedAt) })
            : t('sync.neverSynced')}
        </p>
      </PopoverContent>
    </Popover>
  );
}
