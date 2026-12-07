import { useQuery } from '@tanstack/react-query';
import { RotateCcw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PageIcon } from '@/components/page-icon';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { keys, usePageMutations } from '@/lib/queries';
import { useWorkspaceContext } from './outlet-context';

export function TrashPage() {
  const { t, i18n } = useTranslation();
  const { workspace } = useWorkspaceContext();
  const trash = useQuery({
    queryKey: keys.trash(workspace.id),
    queryFn: () => api.pages.trashList(workspace.id),
  });
  const { restore, destroy } = usePageMutations(workspace.id);
  const canEdit = workspace.role !== 'guest';

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl px-6 pb-24 pt-20 md:px-12">
        <h1 className="mb-6 text-3xl font-bold tracking-tight">{t('trash.title')}</h1>
        {trash.data?.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('trash.empty')}</p>
        )}
        <ul className="divide-y rounded-xl border">
          {trash.data?.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-4 py-3">
              <PageIcon icon={p.icon} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{p.title || t('common.untitled')}</p>
                <p className="text-xs text-muted-foreground">
                  {t('trash.deletedAt', {
                    date: new Date(p.deletedAt).toLocaleString(i18n.language),
                  })}
                </p>
              </div>
              {canEdit && (
                <>
                  <Button variant="ghost" size="sm" onClick={() => restore.mutate(p.id)}>
                    <RotateCcw />
                    {t('trash.restore')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t('trash.deleteForever')}
                    title={t('trash.deleteForever')}
                    onClick={() => {
                      if (
                        window.confirm(
                          t('trash.confirmDelete', { title: p.title || t('common.untitled') }),
                        )
                      )
                        destroy.mutate(p.id);
                    }}
                  >
                    <Trash2 className="text-destructive" />
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
