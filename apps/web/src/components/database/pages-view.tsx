import type { DbView, DbViewType } from '@novio/shared';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { BoardView } from './board-view';
import { CalendarView } from './calendar-view';
import { VIEW_ICONS } from './database-view';
import { TableView } from './table-view';
import { ViewToolbar } from './toolbar';
import { UPDATED_PROPERTY, usePagesModel } from './use-pages-model';
import { valuesFromFilters } from './shared';

export const defaultPagesView = (name: string): DbView => ({
  id: 'all',
  name,
  type: 'table',
  filters: [],
  sorts: [{ propertyId: UPDATED_PROPERTY, direction: 'desc' }],
  hiddenProperties: [],
});

/** The workspace's pages through a view (table, board or calendar) with filters and sorts. */
export default function PagesView({
  workspaceId,
  view,
  onViewChange,
  editable,
}: {
  workspaceId: string;
  view: DbView;
  onViewChange: (view: DbView) => void;
  editable: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const model = usePagesModel(workspaceId, { onViewChange, withComputed: true });
  if (model.loading)
    return <div className="h-40 animate-pulse rounded bg-muted/40" aria-busy="true" />;

  const setType = (type: DbViewType) =>
    onViewChange({
      ...view,
      type,
      groupBy: view.groupBy ?? model.properties.find((p) => p.type === 'select')?.id ?? null,
      dateProperty:
        view.dateProperty ??
        model.properties.find((p) => p.type === 'date')?.id ??
        UPDATED_PROPERTY,
    });
  const props = { view, model, editable, workspaceId };
  return (
    <div data-testid="pages-view">
      <div className="mb-1 flex flex-wrap items-center gap-1 border-b pb-1">
        <div
          role="radiogroup"
          aria-label={t('allPages.layout')}
          className="flex w-full gap-0.5 overflow-x-auto sm:mr-auto sm:w-auto"
        >
          {(['table', 'board', 'calendar'] as const).map((type) => {
            const Icon = VIEW_ICONS[type];
            return (
              <button
                key={type}
                type="button"
                role="radio"
                aria-checked={view.type === type}
                onClick={() => setType(type)}
                className={cn(
                  'flex h-8 items-center gap-1.5 rounded px-2 text-sm hover:bg-muted',
                  view.type === type ? 'font-medium text-foreground' : 'text-muted-foreground',
                )}
              >
                <Icon className="size-4" />
                {t(`database.views.${type}`)}
              </button>
            );
          })}
        </div>
        <ViewToolbar view={view} model={model} />
        {editable && (
          <Button
            size="sm"
            onClick={() =>
              view.type === 'table'
                ? model.requestDraft()
                : void model
                    .createRow(valuesFromFilters(view, model))
                    .then((row) => navigate(`/w/${workspaceId}/p/${row.id}`))
            }
          >
            <Plus /> {t('sidebar.newPage')}
          </Button>
        )}
      </div>
      {view.type === 'table' && <TableView {...props} />}
      {view.type === 'board' && <BoardView {...props} />}
      {view.type === 'calendar' && <CalendarView {...props} />}
    </div>
  );
}
