import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import type { Page } from '@novio/shared';
import { Button } from '@/components/ui/button';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { setWhiteboardAssetPath } from '@/lib/whiteboard-assets';
import { fileUrlResolver } from './editor/file-urls';

const StaticViewer = lazy(() => import('./editor/static-viewer'));
const WhiteboardViewer = lazy(() => {
  setWhiteboardAssetPath();
  return import('./whiteboard/public-whiteboard');
});
const resolveFileUrl = fileUrlResolver((id) => api.files.get(id));
const noLinks = { pageInfo: () => undefined, hrefFor: () => null };

/** Version history: list of snapshots, preview, restore. */
export function VersionHistoryDialog({
  page,
  open,
  onOpenChange,
  canRestore,
}: {
  page: Page;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canRestore: boolean;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const versions = useQuery({
    queryKey: ['versions', page.id],
    queryFn: () => api.pages.versions(page.id),
    enabled: open,
  });
  const current = selected ?? versions.data?.[0]?.id ?? null;
  const detail = useQuery({
    queryKey: ['version', page.id, current],
    queryFn: () => api.pages.version(page.id, current!),
    enabled: open && Boolean(current),
  });
  const restore = useMutation({
    mutationFn: () => api.pages.restoreVersion(page.id, current!),
    onSuccess: () => {
      toast.success(t('versions.restored'));
      void qc.invalidateQueries({ queryKey: ['versions', page.id] });
      void qc.invalidateQueries({ queryKey: ['page', page.id] });
      onOpenChange(false);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const format = (iso: string) =>
    new Date(iso).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-4 z-50 flex flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-2xl md:inset-x-[8vw] md:inset-y-[6vh]"
        >
          <header className="flex items-center gap-2 border-b px-4 py-3">
            <History className="size-4 text-muted-foreground" />
            <DialogPrimitive.Title className="flex-1 text-sm font-semibold">
              {t('versions.title')}
            </DialogPrimitive.Title>
            {canRestore && current && (
              <Button size="sm" onClick={() => restore.mutate()} disabled={restore.isPending}>
                {t('versions.restore')}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('common.close')}
            </Button>
          </header>
          <div className="flex min-h-0 flex-1 flex-col-reverse md:flex-row">
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6 md:px-12">
              {versions.data?.length === 0 && (
                <p className="text-sm text-muted-foreground">{t('versions.empty')}</p>
              )}
              {detail.data && (
                <>
                  <h1 className="mb-4 text-3xl font-bold tracking-tight">
                    {detail.data.title || t('common.untitled')}
                  </h1>
                  <Suspense fallback={null}>
                    {page.kind === 'whiteboard' ? (
                      <div className="h-[60vh] overflow-hidden rounded-lg border">
                        <WhiteboardViewer
                          key={detail.data.id}
                          pageId={page.id}
                          ydoc={detail.data.ydoc}
                          resolveFileUrl={resolveFileUrl}
                        />
                      </div>
                    ) : (
                      <StaticViewer
                        key={detail.data.id}
                        ydoc={detail.data.ydoc}
                        resolveFileUrl={resolveFileUrl}
                        links={noLinks}
                      />
                    )}
                  </Suspense>
                </>
              )}
            </div>
            <ul
              className="max-h-48 shrink-0 overflow-y-auto border-b p-2 md:max-h-none md:w-72 md:border-b-0 md:border-l"
              aria-label={t('versions.title')}
            >
              {versions.data?.map((v) => (
                <li key={v.id}>
                  <button
                    onClick={() => setSelected(v.id)}
                    className={cn(
                      'w-full rounded-md px-3 py-2 text-left hover:bg-muted',
                      v.id === current && 'bg-muted',
                    )}
                    aria-current={v.id === current}
                  >
                    <span className="block text-sm font-medium">{format(v.createdAt)}</span>
                    <span className="block text-xs text-muted-foreground">
                      {v.reason === 'restore'
                        ? t('versions.beforeRestore')
                        : (v.author?.name ?? t('notifications.someone'))}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
