import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { usePageContextMenu } from '@/components/page-menu';
import { PageIcon } from '@/components/page-icon';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';
import { usePageMutations, usePages } from '@/lib/queries';
import { useWorkspaceContext } from './outlet-context';

export function HomePage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { workspace } = useWorkspaceContext();
  const pages = usePages(workspace.id);
  const { create } = usePageMutations(workspace.id);
  const navigate = useNavigate();
  const pageMenu = usePageContextMenu();
  const recent = [...(pages.data ?? [])]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 8);

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl px-6 pb-24 pt-20 md:px-12">
        <h1 className="text-3xl font-bold tracking-tight">
          {t('home.greeting', { name: user?.name ?? '' })}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {new Date().toLocaleDateString(i18n.language, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
          })}
        </p>
        <h2 className="mb-3 mt-10 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {t('home.recent')}
        </h2>
        {recent.length === 0 && !pages.isLoading ? (
          <div className="rounded-xl border border-dashed p-10 text-center">
            <p className="text-sm text-muted-foreground">{t('home.empty')}</p>
            {workspace.role !== 'guest' && (
              <Button
                className="mt-4"
                onClick={async () => {
                  const page = await create.mutateAsync({});
                  void navigate(`/w/${workspace.id}/p/${page.id}`);
                }}
              >
                <Plus />
                {t('sidebar.newPage')}
              </Button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {recent.map((p) => (
              <Link
                key={p.id}
                to={`/w/${workspace.id}/p/${p.id}`}
                onContextMenu={pageMenu?.(p.id)}
                className="flex h-28 flex-col justify-between rounded-xl border bg-card p-3 transition-colors hover:bg-muted"
              >
                <PageIcon icon={p.icon} kind={p.kind} className="text-2xl" />
                <span className="line-clamp-2 text-sm font-medium">
                  {p.title || t('common.untitled')}
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
