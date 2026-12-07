import type { DbViewType } from '@novio/shared';
import {
  CalendarDays,
  ChevronDown,
  Copy,
  Kanban,
  Pencil,
  Plus,
  Table2,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { BoardView } from './board-view';
import { CalendarView } from './calendar-view';
import { valuesFromFilters } from './shared';
import { TableView } from './table-view';
import { ViewToolbar } from './toolbar';
import { useDatabaseModel } from './use-database-model';

export const VIEW_ICONS: Record<DbViewType, typeof Table2> = {
  table: Table2,
  board: Kanban,
  calendar: CalendarDays,
};

/** Full-page database: view tabs, toolbar (filters, sorts, properties) and the active view. */
export default function DatabaseView({
  databaseId,
  workspaceId,
  editable,
}: {
  databaseId: string;
  workspaceId: string;
  editable: boolean;
}) {
  const { t } = useTranslation();
  const model = useDatabaseModel(databaseId, workspaceId);
  const [params, setParams] = useSearchParams();
  const [renaming, setRenaming] = useState<string | null>(null);

  if (model.loading) {
    return <div className="h-40 animate-pulse rounded bg-muted/40" aria-busy="true" />;
  }
  if (model.error) return null;
  const view = model.views.find((v) => v.id === params.get('v')) ?? model.views[0]!;
  const select = (id: string) =>
    setParams(
      (p) => {
        p.set('v', id);
        return p;
      },
      { replace: true },
    );

  const props = { view, model, editable, workspaceId };
  return (
    <div className="mt-4" data-testid="database">
      <div className="mb-1 flex flex-wrap items-center gap-1 border-b pb-1">
        <div
          role="tablist"
          aria-label={t('database.viewsLabel')}
          className="flex w-full min-w-0 items-center gap-0.5 overflow-x-auto sm:w-auto sm:flex-1 sm:flex-wrap"
        >
          {model.views.map((v) => {
            const Icon = VIEW_ICONS[v.type];
            const active = v.id === view.id;
            if (renaming === v.id) {
              return (
                <input
                  key={v.id}
                  autoFocus
                  aria-label={t('database.viewName')}
                  defaultValue={v.name}
                  className="h-8 w-36 rounded border bg-background px-2 text-sm"
                  onBlur={(e) => {
                    const name = e.target.value.trim();
                    if (name && name !== v.name) model.updateView({ ...v, name });
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') setRenaming(null);
                  }}
                />
              );
            }
            return (
              <div key={v.id} className="flex items-center">
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => select(v.id)}
                  onDoubleClick={() => editable && setRenaming(v.id)}
                  className={cn(
                    'flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2 text-sm hover:bg-muted',
                    active ? 'font-medium text-foreground' : 'text-muted-foreground',
                  )}
                >
                  <Icon className="size-4" />
                  {v.name}
                </button>
                {active && editable && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={t('database.renameView')}
                        className="rounded p-0.5 text-muted-foreground hover:bg-muted"
                      >
                        <ChevronDown className="size-3.5" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuItem onSelect={() => setRenaming(v.id)}>
                        <Pencil /> {t('database.renameView')}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => select(model.duplicateView(v).id)}>
                        <Copy /> {t('database.duplicateView')}
                      </DropdownMenuItem>
                      {model.views.length > 1 && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            onSelect={() => {
                              model.deleteView(v.id);
                              select(model.views.find((x) => x.id !== v.id)!.id);
                            }}
                          >
                            <Trash2 /> {t('database.deleteView')}
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            );
          })}
          {editable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('database.addView')}
                  title={t('database.addView')}
                >
                  <Plus />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {(['table', 'board', 'calendar'] as const).map((type) => {
                  const Icon = VIEW_ICONS[type];
                  return (
                    <DropdownMenuItem key={type} onSelect={() => select(model.addView(type).id)}>
                      <Icon /> {t(`database.views.${type}`)}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        <ViewToolbar view={view} model={model} />
        {editable && (
          <Button
            size="sm"
            onClick={() =>
              view.type === 'table'
                ? model.requestDraft()
                : void model.createRow(valuesFromFilters(view, model))
            }
          >
            {t('database.newRow')}
          </Button>
        )}
      </div>
      {view.type === 'table' && <TableView {...props} />}
      {view.type === 'board' && <BoardView {...props} />}
      {view.type === 'calendar' && <CalendarView {...props} />}
      <p className="mt-1 text-xs text-muted-foreground">
        {t('database.rowCount', { count: model.rows.length })}
      </p>
    </div>
  );
}
