import { applyView, groupRows, type DbView } from '@novio/shared';
import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { CellDisplay, OptionTag } from './cell';
import { rowUrl, valuesFromFilters } from './shared';
import type { ViewModel } from './use-database-model';
import { usePageContextMenu } from '@/components/page-menu';

export function BoardView({
  view,
  model,
  editable,
  workspaceId,
}: {
  view: DbView;
  model: ViewModel;
  editable: boolean;
  workspaceId: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pageMenu = usePageContextMenu();
  const group = model.properties.find((p) => p.id === view.groupBy && p.type === 'select');
  const rows = useMemo(
    () => applyView(model.rows, model.properties, view),
    [model.rows, model.properties, view],
  );
  const columns = useMemo(() => (group ? groupRows(rows, group) : []), [rows, group]);
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [newGroup, setNewGroup] = useState('');

  if (!group) {
    return (
      <div className="space-y-3 rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
        <p>{t('database.boardNeedsSelect')}</p>
        {editable && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => model.addPropertyForView(view, 'select')}
          >
            {t('database.createSelect')}
          </Button>
        )}
      </div>
    );
  }
  const shown = model.properties.filter(
    (p) => p.id !== group.id && !view.hiddenProperties.includes(p.id),
  );

  return (
    <div className="flex gap-3 overflow-x-auto pb-4" data-testid="database-board">
      {columns.map((col) => {
        const key = col.option?.id ?? '__none';
        // The empty column is only shown when it has cards.
        if (!col.option && col.rows.length === 0) return null;
        return (
          <section
            key={key}
            aria-label={col.option?.name ?? t('database.noGroup', { name: group.name })}
            className={cn(
              'flex w-64 shrink-0 flex-col gap-2 rounded-lg p-1.5',
              over === key ? 'bg-primary/10' : 'bg-muted/40',
            )}
            onDragOver={(e) => {
              if (!editable || !dragged) return;
              e.preventDefault();
              setOver(key);
            }}
            onDragLeave={() => setOver((o) => (o === key ? null : o))}
            onDrop={() => {
              if (dragged) model.setValue(dragged, group.id, col.option?.id ?? null);
              setDragged(null);
              setOver(null);
            }}
          >
            <header className="flex items-center gap-2 px-1 text-sm">
              {col.option ? (
                <OptionTag option={col.option} />
              ) : (
                <span className="text-muted-foreground">
                  {t('database.noGroup', { name: group.name })}
                </span>
              )}
              <span className="text-xs text-muted-foreground">{col.rows.length}</span>
            </header>
            {col.rows.map((row) => (
              <article
                key={row.id}
                draggable={editable}
                onDragStart={() => setDragged(row.id)}
                onDragEnd={() => {
                  setDragged(null);
                  setOver(null);
                }}
                onClick={() => void navigate(rowUrl(workspaceId, row))}
                onContextMenu={pageMenu?.(row.id)}
                onKeyDown={(e) => e.key === 'Enter' && void navigate(rowUrl(workspaceId, row))}
                tabIndex={0}
                role="link"
                data-testid="board-card"
                className={cn(
                  'cursor-pointer space-y-1.5 rounded-md border bg-background p-2 text-sm shadow-sm hover:bg-muted/30',
                  dragged === row.id && 'opacity-40',
                )}
              >
                <div className="font-medium">
                  {row.icon && <span className="mr-1">{row.icon}</span>}
                  {row.title || (
                    <span className="text-muted-foreground">{t('database.untitledRow')}</span>
                  )}
                </div>
                {shown.map((p) => (
                  <div key={p.id} className="text-xs empty:hidden">
                    <CellDisplay prop={p} row={row} members={model.members} />
                  </div>
                ))}
              </article>
            ))}
            {editable && (
              <button
                type="button"
                onClick={() =>
                  void model.createRow({
                    ...valuesFromFilters(view, model),
                    [group.id]: col.option?.id ?? null,
                  })
                }
                className="flex items-center gap-1 rounded px-1 py-1 text-left text-sm text-muted-foreground hover:bg-muted"
              >
                <Plus className="size-4" /> {t('database.newRow')}
              </button>
            )}
          </section>
        );
      })}
      {editable && (
        <div className="w-56 shrink-0 p-1.5">
          <input
            aria-label={t('database.addOption')}
            placeholder={`+ ${t('database.addOption')}`}
            className="w-full rounded bg-transparent px-1 py-1 text-sm outline-none placeholder:text-muted-foreground"
            value={newGroup}
            onChange={(e) => setNewGroup(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && newGroup.trim()) {
                model.createOption(group, newGroup.trim());
                setNewGroup('');
              }
            }}
          />
        </div>
      )}
    </div>
  );
}
