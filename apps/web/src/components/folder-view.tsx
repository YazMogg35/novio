import { sortChildren, type Page } from '@novio/shared';
import { ArrowDownAZ, FilePlus2, FolderPlus, ListOrdered, Shapes, Table2 } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { PageIcon } from '@/components/page-icon';
import { Button } from '@/components/ui/button';
import { usePageMutations, usePages } from '@/lib/queries';

/** Contents of a folder: its notes, sub-folders and databases. */
export function FolderView({ page, editable }: { page: Page; editable: boolean }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const pages = usePages(page.workspaceId);
  const { create, update } = usePageMutations(page.workspaceId);
  const { items, counts } = useMemo(() => {
    const all = pages.data ?? [];
    const counts = new Map<string, number>();
    for (const p of all) if (p.parentId) counts.set(p.parentId, (counts.get(p.parentId) ?? 0) + 1);
    const children = all.filter((p) => p.parentId === page.id && !p.isTemplate);
    return { items: sortChildren(children, page.childrenOrder), counts };
  }, [pages.data, page.id, page.childrenOrder]);
  const alphabetical = page.childrenOrder === 'title';
  const formatDate = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });

  const add = (kind: 'page' | 'folder' | 'database' | 'whiteboard') =>
    create.mutate(
      { parentId: page.id, kind },
      { onSuccess: (created) => void navigate(`/w/${page.workspaceId}/p/${created.id}`) },
    );

  return (
    <div className="mt-6" data-testid="folder-view">
      {editable && (
        <div className="mb-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => add('page')}>
            <FilePlus2 /> {t('folder.newNote')}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => add('folder')}>
            <FolderPlus /> {t('folder.new')}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => add('database')}>
            <Table2 /> {t('database.newShort')}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => add('whiteboard')}>
            <Shapes /> {t('whiteboard.title')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            aria-pressed={alphabetical}
            onClick={() =>
              update.mutate({
                id: page.id,
                body: { childrenOrder: alphabetical ? 'manual' : 'title' },
              })
            }
          >
            {alphabetical ? <ListOrdered /> : <ArrowDownAZ />}
            {alphabetical ? t('folder.sortManual') : t('folder.sortAlphabetical')}
          </Button>
        </div>
      )}
      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          <p className="font-medium">{t('folder.empty')}</p>
          {editable && <p className="mt-1">{t('folder.emptyHint')}</p>}
        </div>
      ) : (
        <ul className="divide-y rounded-lg border" aria-label={page.title || t('folder.folder')}>
          {items.map((p) => (
            <li key={p.id}>
              <Link
                to={`/w/${page.workspaceId}/p/${p.id}`}
                className="flex items-center gap-3 px-3 py-2.5 text-sm hover:bg-muted/50"
              >
                <PageIcon icon={p.icon} kind={p.kind} />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {p.title || t('common.untitled')}
                </span>
                {p.kind === 'folder' && (
                  <span className="text-xs text-muted-foreground">
                    {t('folder.items', { count: counts.get(p.id) ?? 0 })}
                  </span>
                )}
                <span className="hidden w-28 text-right text-xs text-muted-foreground sm:block">
                  {formatDate.format(new Date(p.updatedAt))}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
