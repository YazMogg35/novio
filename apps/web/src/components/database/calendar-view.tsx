import { applyView, monthGrid, rowsByDay, toDay, type DbRow, type DbView } from '@novio/shared';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { rowUrl, valuesFromFilters } from './shared';
import type { ViewModel } from './use-database-model';
import { usePageContextMenu } from '@/components/page-menu';

const MAX_PER_DAY = 3;

export function CalendarView({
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
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const pageMenu = usePageContextMenu();
  const now = new Date();
  const [month, setMonth] = useState({ year: now.getFullYear(), month: now.getMonth() });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const dateProp = model.properties.find(
    (p) =>
      p.id === view.dateProperty &&
      (p.type === 'date' || p.type === 'created_time' || p.type === 'updated_time'),
  );
  const rows = useMemo(
    () => applyView(model.rows, model.properties, view),
    [model.rows, model.properties, view],
  );
  const byDay = useMemo(
    () => (dateProp ? rowsByDay(rows, dateProp) : new Map<string, DbRow[]>()),
    [rows, dateProp],
  );
  const weeks = useMemo(() => monthGrid(month.year, month.month), [month]);

  if (!dateProp) {
    return (
      <div className="space-y-3 rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
        <p>{t('database.calendarNeedsDate')}</p>
        {editable && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => model.addPropertyForView(view, 'date')}
          >
            {t('database.createDate')}
          </Button>
        )}
      </div>
    );
  }
  const canPlace = editable && dateProp.type === 'date';
  const today = toDay(now);
  const shift = (delta: number) =>
    setMonth(({ year, month: m }) => {
      const d = new Date(year, m + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  const weekdays = weeks[0]!.map((day) =>
    new Intl.DateTimeFormat(i18n.language, { weekday: 'short' }).format(
      new Date(`${day}T00:00:00`),
    ),
  );
  const monthLabel = new Intl.DateTimeFormat(i18n.language, {
    month: 'long',
    year: 'numeric',
  }).format(new Date(month.year, month.month, 1));

  return (
    <div data-testid="database-calendar">
      <div className="mb-2 flex items-center gap-1">
        <h3 className="mr-auto text-base font-semibold first-letter:uppercase" aria-live="polite">
          {monthLabel}
        </h3>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => shift(-1)}
          aria-label={t('database.previous')}
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setMonth({ year: now.getFullYear(), month: now.getMonth() })}
        >
          {t('database.today')}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => shift(1)}
          aria-label={t('database.next')}
        >
          <ChevronRight />
        </Button>
      </div>
      <div className="grid grid-cols-7 border-l border-t text-sm">
        {weekdays.map((d) => (
          <div key={d} className="border-b border-r px-2 py-1 text-xs text-muted-foreground">
            {d}
          </div>
        ))}
        {weeks.flat().map((day) => {
          const inMonth = Number(day.slice(5, 7)) - 1 === month.month;
          const items = byDay.get(day) ?? [];
          const visible = expanded === day ? items : items.slice(0, MAX_PER_DAY);
          return (
            <div
              key={day}
              data-day={day}
              className={cn(
                'group min-h-24 border-b border-r p-1',
                !inMonth && 'bg-muted/30 text-muted-foreground',
              )}
              onDragOver={(e) => canPlace && dragged && e.preventDefault()}
              onDrop={() => {
                if (!dragged) return;
                const current = model.rows.find((r) => r.id === dragged)?.values[dateProp.id];
                const time =
                  typeof current === 'string' && current.length > 10 ? current.slice(10) : '';
                model.setValue(dragged, dateProp.id, day + time);
                setDragged(null);
              }}
            >
              <div className="mb-1 flex items-center justify-between">
                <span
                  className={cn(
                    'flex size-6 items-center justify-center rounded-full text-xs',
                    day === today && 'bg-primary font-semibold text-primary-foreground',
                  )}
                >
                  {Number(day.slice(8))}
                </span>
                {canPlace && (
                  <button
                    type="button"
                    aria-label={`${t('database.newRow')} ${day}`}
                    onClick={() =>
                      void model.createRow({
                        ...valuesFromFilters(view, model),
                        [dateProp.id]: day,
                      })
                    }
                    className="opacity-0 hover:text-foreground group-hover:opacity-60"
                  >
                    <Plus className="size-4" />
                  </button>
                )}
              </div>
              <div className="space-y-0.5">
                {visible.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    draggable={canPlace}
                    onDragStart={() => setDragged(row.id)}
                    onDragEnd={() => setDragged(null)}
                    onClick={() => void navigate(rowUrl(workspaceId, row))}
                    onContextMenu={pageMenu?.(row.id)}
                    className="block w-full truncate rounded border bg-background px-1.5 py-0.5 text-left text-xs shadow-sm hover:bg-muted"
                    data-testid="calendar-item"
                  >
                    {row.icon && <span className="mr-1">{row.icon}</span>}
                    {row.title || t('database.untitledRow')}
                  </button>
                ))}
                {items.length > MAX_PER_DAY && expanded !== day && (
                  <button
                    type="button"
                    onClick={() => setExpanded(day)}
                    className="px-1 text-xs text-muted-foreground hover:text-foreground"
                  >
                    {t('database.more', { count: items.length - MAX_PER_DAY })}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
