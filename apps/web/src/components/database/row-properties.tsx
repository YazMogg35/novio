import { useQuery } from '@tanstack/react-query';
import type { DbRow, Page } from '@novio/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api } from '@/lib/api';
import { Cell } from './cell';
import { useDatabaseModel } from './use-database-model';

/** Properties of a database row, shown above its document. */
export default function RowProperties({ page, editable }: { page: Page; editable: boolean }) {
  const { t } = useTranslation();
  const model = useDatabaseModel(page.parentId!, page.workspaceId);
  // The row may not be in the cached list yet (opened from a link): fetch the list once.
  const row: DbRow | undefined = model.rows.find((r) => r.id === page.id);
  const parent = useQuery({
    queryKey: ['page', page.parentId],
    queryFn: () => api.pages.get(page.parentId!),
    retry: false,
  });
  if (model.loading || !row) return null;
  return (
    <section
      aria-label={t('database.properties')}
      className="mb-4 mt-2 space-y-0.5 border-b pb-4"
      data-testid="row-properties"
    >
      {parent.data && (
        <Link
          to={`/w/${page.workspaceId}/p/${page.parentId}`}
          className="mb-2 inline-block text-xs text-muted-foreground hover:underline"
        >
          {parent.data.icon ? `${parent.data.icon} ` : ''}
          {parent.data.title || t('common.untitled')}
        </Link>
      )}
      {model.properties.map((p) => (
        <div key={p.id} className="flex items-start gap-2">
          <div className="w-40 shrink-0 truncate px-1 py-1.5 text-sm text-muted-foreground">
            {p.name}
          </div>
          <div className="min-w-0 flex-1 rounded hover:bg-muted/50">
            <Cell
              prop={p}
              row={row}
              editable={editable}
              members={model.members}
              onChange={(value) => model.setValue(row.id, p.id, value)}
              onCreateOption={model.createOption}
            />
          </div>
        </div>
      ))}
    </section>
  );
}
