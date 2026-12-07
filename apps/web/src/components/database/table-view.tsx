import { applyView, type DbView } from '@novio/shared';
import { ArrowUpRight, GripVertical, Plus, Trash2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { Cell } from './cell';
import { PROPERTY_TYPES, PropertyMenu } from './property-menu';
import { rowUrl, TitleInput, valuesFromFilters } from './shared';
import type { ViewModel } from './use-database-model';
import { usePageContextMenu } from '@/components/page-menu';

export function TableView({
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
  const pageMenu = usePageContextMenu();
  const rows = useMemo(
    () => applyView(model.rows, model.properties, view),
    [model.rows, model.properties, view],
  );
  const columns = model.properties.filter((p) => !view.hiddenProperties.includes(p.id));
  const [dragged, setDragged] = useState<string | null>(null);
  const canReorder = editable && model.canReorder && view.sorts.length === 0;

  // New row: an input focused at once (nothing typed is lost while the row is being created).
  const [draft, setDraft] = useState<string | null>(null);
  const [lastRequest, setLastRequest] = useState(model.draftRequest);
  if (model.draftRequest !== lastRequest) {
    setLastRequest(model.draftRequest);
    setDraft('');
  }
  const addRow = () => setDraft('');
  // Enter then blur both commit: only the first one counts.
  const committed = useRef(false);
  if (draft === '') committed.current = false;
  const commitDraft = (title: string, focusNew: boolean) => {
    if (committed.current) return;
    committed.current = true;
    setDraft(null);
    if (!title.trim()) return;
    void model.createRow(valuesFromFilters(view, model), title.trim(), { focus: focusNew });
  };

  return (
    <div className="overflow-x-auto pb-2">
      <table className="w-max min-w-full border-collapse text-sm" data-testid="database-table">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th className="w-6" />
            <th className="min-w-64 border-r px-2 py-1.5 font-normal">{t('database.name')}</th>
            {columns.map((p) => (
              <th key={p.id} className="min-w-40 border-r p-0 font-normal">
                {editable ? (
                  <PropertyMenu prop={p} view={view} model={model}>
                    <button
                      type="button"
                      className="w-full truncate px-2 py-1.5 text-left hover:bg-muted"
                    >
                      {p.name}
                    </button>
                  </PropertyMenu>
                ) : (
                  <span className="block px-2 py-1.5">{p.name}</span>
                )}
              </th>
            ))}
            {editable && (
              <th className="w-10 p-0 font-normal">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={t('database.addProperty')}
                      title={t('database.addProperty')}
                      className="flex w-full items-center justify-center px-2 py-1.5 hover:bg-muted"
                    >
                      <Plus className="size-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuLabel>{t('database.addProperty')}</DropdownMenuLabel>
                    {PROPERTY_TYPES.map((type) => (
                      <DropdownMenuItem key={type} onSelect={() => model.addProperty(type)}>
                        {t(`database.types.${type}`)}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              key={row.id}
              className={cn('group border-b hover:bg-muted/40', dragged === row.id && 'opacity-40')}
              data-testid="database-row"
              onContextMenu={pageMenu?.(row.id)}
              onDragOver={(e) => canReorder && dragged && e.preventDefault()}
              onDrop={() => {
                if (!dragged || dragged === row.id) return;
                // Dropped on a row: placed right after it (or first when dropped on the first row).
                const from = rows.findIndex((r) => r.id === dragged);
                const afterId = from > index ? (rows[index - 1]?.id ?? null) : row.id;
                model.moveRow(dragged, afterId);
                setDragged(null);
              }}
            >
              <td className="w-6 align-middle">
                {canReorder && (
                  <span
                    draggable
                    onDragStart={() => setDragged(row.id)}
                    onDragEnd={() => setDragged(null)}
                    className="flex cursor-grab justify-center opacity-0 group-hover:opacity-50"
                    aria-hidden
                  >
                    <GripVertical className="size-4" />
                  </span>
                )}
              </td>
              <td className="border-r px-2 py-1">
                <div className="flex items-center gap-1">
                  {row.icon && <span>{row.icon}</span>}
                  {editable ? (
                    <TitleInput
                      row={row}
                      autoFocus={model.focusRowId === row.id}
                      onRename={(title) => model.renameRow(row.id, title)}
                    />
                  ) : (
                    <span className="flex-1 font-medium">
                      {row.title || t('database.untitledRow')}
                    </span>
                  )}
                  <Link
                    to={rowUrl(workspaceId, row)}
                    className="flex items-center gap-0.5 rounded border bg-background px-1.5 py-0.5 text-xs text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100 focus:opacity-100"
                    aria-label={`${t('database.open')} ${row.title}`}
                  >
                    <ArrowUpRight className="size-3" />
                    {t('database.open')}
                  </Link>
                </div>
              </td>
              {columns.map((p) => (
                <td key={p.id} className="max-w-80 border-r p-0 align-top">
                  <Cell
                    prop={p}
                    row={row}
                    editable={editable}
                    members={model.members}
                    onChange={(value) => model.setValue(row.id, p.id, value)}
                    onCreateOption={model.createOption}
                  />
                </td>
              ))}
              {editable && (
                <td className="w-10 text-center">
                  <button
                    type="button"
                    aria-label={t('database.deleteRow')}
                    title={t('database.deleteRow')}
                    onClick={() => model.deleteRow(row.id)}
                    className="opacity-0 hover:text-destructive group-hover:opacity-60"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </td>
              )}
            </tr>
          ))}
          {draft !== null && (
            <tr className="border-b" data-testid="database-row">
              <td className="w-6" />
              <td className="border-r px-2 py-1">
                <input
                  autoFocus
                  aria-label={t('database.name')}
                  placeholder={t('database.untitledRow')}
                  className="w-full bg-transparent text-sm font-medium outline-none placeholder:font-normal placeholder:text-muted-foreground/60"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitDraft(draft, false);
                    if (e.key === 'Escape') setDraft(null);
                  }}
                  onBlur={() => commitDraft(draft, false)}
                />
              </td>
              <td colSpan={columns.length + (editable ? 1 : 0)} />
            </tr>
          )}
        </tbody>
      </table>
      {rows.length === 0 && draft === null && (
        <p className="px-8 py-3 text-sm text-muted-foreground">
          {model.rows.length === 0 ? t('database.noRows') : t('database.noMatch')}
        </p>
      )}
      {editable && (
        <button
          type="button"
          onClick={() => void addRow()}
          className="flex w-full items-center gap-1 px-7 py-1.5 text-left text-sm text-muted-foreground hover:bg-muted/40"
        >
          <Plus className="size-4" /> {t('database.newRow')}
        </button>
      )}
    </div>
  );
}
