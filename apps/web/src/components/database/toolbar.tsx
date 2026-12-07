import {
  TITLE_PROPERTY,
  type DbFilter,
  type DbFilterOp,
  type DbProperty,
  type DbView,
} from '@novio/shared';
import { ArrowUpDown, Eye, EyeOff, Filter, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { ViewModel } from './use-database-model';

const OPS_BY_TYPE: Record<string, DbFilterOp[]> = {
  text: ['contains', 'not_contains', 'equals', 'not_equals', 'is_empty', 'is_not_empty'],
  number: ['equals', 'not_equals', 'gt', 'lt', 'gte', 'lte', 'is_empty', 'is_not_empty'],
  date: ['equals', 'gt', 'lt', 'gte', 'lte', 'is_empty', 'is_not_empty'],
  select: ['equals', 'not_equals', 'is_empty', 'is_not_empty'],
  multi_select: ['contains', 'not_contains', 'is_empty', 'is_not_empty'],
  checkbox: ['equals'],
  person: ['equals', 'not_equals', 'is_empty', 'is_not_empty'],
};

const opsFor = (prop?: DbProperty) => {
  const type = prop?.type ?? 'text';
  if (type === 'created_time' || type === 'updated_time') return OPS_BY_TYPE.date!;
  return OPS_BY_TYPE[type] ?? OPS_BY_TYPE.text!;
};

function ToolbarPopover({
  icon,
  label,
  active,
  children,
}: {
  icon: ReactNode;
  label: string;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={cn('text-muted-foreground', active && 'text-primary')}
        >
          {icon}
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem] max-w-[calc(100vw-2rem)] space-y-2 p-3">
        {children}
      </PopoverContent>
    </Popover>
  );
}

const selectClass = 'min-w-0 rounded border bg-background px-1.5 py-1 text-sm';

export function ViewToolbar({ view, model }: { view: DbView; model: ViewModel }) {
  const { t } = useTranslation();
  const columns: { id: string; name: string; prop?: DbProperty }[] = [
    { id: TITLE_PROPERTY, name: t('database.name') },
    ...model.properties.map((p) => ({ id: p.id, name: p.name, prop: p })),
  ];
  const propOf = (id: string) => model.properties.find((p) => p.id === id);
  const setFilters = (filters: DbFilter[]) => model.updateView({ ...view, filters });

  return (
    <div className="flex flex-wrap items-center gap-0.5">
      <ToolbarPopover
        icon={<Filter />}
        label={t('database.filter')}
        active={view.filters.length > 0}
      >
        <div className="text-xs font-medium text-muted-foreground">{t('database.filters')}</div>
        {view.filters.map((f, i) => {
          const prop = propOf(f.propertyId);
          const update = (patch: Partial<DbFilter>) =>
            setFilters(view.filters.map((x, j) => (j === i ? { ...x, ...patch } : x)));
          const needsValue = f.op !== 'is_empty' && f.op !== 'is_not_empty';
          return (
            <div key={i} className="flex flex-wrap items-center gap-1" data-testid="filter-row">
              <select
                aria-label={t('database.properties')}
                className={selectClass}
                value={f.propertyId}
                onChange={(e) =>
                  update({
                    propertyId: e.target.value,
                    op: opsFor(propOf(e.target.value))[0]!,
                    value: null,
                  })
                }
              >
                {columns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                aria-label={t('database.operator')}
                className={selectClass}
                value={f.op}
                onChange={(e) => update({ op: e.target.value as DbFilterOp })}
              >
                {opsFor(prop).map((op) => (
                  <option key={op} value={op}>
                    {prop?.type === 'checkbox' ? t('database.ops.equals') : t(`database.ops.${op}`)}
                  </option>
                ))}
              </select>
              {needsValue && (
                <FilterValue
                  prop={prop}
                  filter={f}
                  onChange={(value) => update({ value })}
                  model={model}
                />
              )}
              <button
                type="button"
                aria-label={t('database.remove')}
                onClick={() => setFilters(view.filters.filter((_, j) => j !== i))}
                className="ml-auto opacity-60 hover:opacity-100"
              >
                <Trash2 className="size-4" />
              </button>
            </div>
          );
        })}
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            setFilters([...view.filters, { propertyId: TITLE_PROPERTY, op: 'contains', value: '' }])
          }
        >
          + {t('database.addFilter')}
        </Button>
      </ToolbarPopover>

      <ToolbarPopover
        icon={<ArrowUpDown />}
        label={t('database.sort')}
        active={view.sorts.length > 0}
      >
        <div className="text-xs font-medium text-muted-foreground">{t('database.sorts')}</div>
        {view.sorts.map((s, i) => (
          <div key={i} className="flex items-center gap-1">
            <select
              aria-label={t('database.properties')}
              className={cn(selectClass, 'flex-1')}
              value={s.propertyId}
              onChange={(e) =>
                model.updateView({
                  ...view,
                  sorts: view.sorts.map((x, j) =>
                    j === i ? { ...x, propertyId: e.target.value } : x,
                  ),
                })
              }
            >
              {columns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              aria-label={t('database.sort')}
              className={selectClass}
              value={s.direction}
              onChange={(e) =>
                model.updateView({
                  ...view,
                  sorts: view.sorts.map((x, j) =>
                    j === i ? { ...x, direction: e.target.value as 'asc' | 'desc' } : x,
                  ),
                })
              }
            >
              <option value="asc">{t('database.ascending')}</option>
              <option value="desc">{t('database.descending')}</option>
            </select>
            <button
              type="button"
              aria-label={t('database.remove')}
              onClick={() =>
                model.updateView({ ...view, sorts: view.sorts.filter((_, j) => j !== i) })
              }
              className="opacity-60 hover:opacity-100"
            >
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            model.updateView({
              ...view,
              sorts: [...view.sorts, { propertyId: TITLE_PROPERTY, direction: 'asc' }],
            })
          }
        >
          + {t('database.addSort')}
        </Button>
      </ToolbarPopover>

      <ToolbarPopover icon={<Eye />} label={t('database.properties')}>
        {view.type === 'board' && (
          <label className="flex items-center justify-between gap-2 text-sm">
            {t('database.groupBy')}
            <select
              aria-label={t('database.groupBy')}
              className={selectClass}
              value={view.groupBy ?? ''}
              onChange={(e) => model.updateView({ ...view, groupBy: e.target.value || null })}
            >
              <option value="">—</option>
              {model.properties
                .filter((p) => p.type === 'select')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </label>
        )}
        {view.type === 'calendar' && (
          <label className="flex items-center justify-between gap-2 text-sm">
            {t('database.dateProperty')}
            <select
              aria-label={t('database.dateProperty')}
              className={selectClass}
              value={view.dateProperty ?? ''}
              onChange={(e) => model.updateView({ ...view, dateProperty: e.target.value || null })}
            >
              <option value="">—</option>
              {model.properties
                .filter(
                  (p) =>
                    p.type === 'date' || p.type === 'created_time' || p.type === 'updated_time',
                )
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </label>
        )}
        <div className="max-h-72 space-y-0.5 overflow-y-auto">
          {model.properties.map((p) => {
            const hidden = view.hiddenProperties.includes(p.id);
            return (
              <button
                key={p.id}
                type="button"
                onClick={() =>
                  model.updateView({
                    ...view,
                    hiddenProperties: hidden
                      ? view.hiddenProperties.filter((id) => id !== p.id)
                      : [...view.hiddenProperties, p.id],
                  })
                }
                className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-sm hover:bg-muted"
              >
                <span className={cn(hidden && 'text-muted-foreground')}>{p.name}</span>
                {hidden ? (
                  <EyeOff className="size-4 opacity-50" />
                ) : (
                  <Eye className="size-4 opacity-70" />
                )}
              </button>
            );
          })}
        </div>
        {view.hiddenProperties.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => model.updateView({ ...view, hiddenProperties: [] })}
          >
            {t('database.showAll')}
          </Button>
        )}
      </ToolbarPopover>
    </div>
  );
}

function FilterValue({
  prop,
  filter,
  onChange,
  model,
}: {
  prop?: DbProperty;
  filter: DbFilter;
  onChange: (value: DbFilter['value']) => void;
  model: ViewModel;
}) {
  const { t } = useTranslation();
  const value = filter.value ?? '';
  const type = prop?.type ?? 'text';
  if (type === 'select' || type === 'multi_select') {
    return (
      <select
        aria-label={t('database.value')}
        className={selectClass}
        value={String(value)}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">—</option>
        {(prop?.options ?? []).map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    );
  }
  if (type === 'person') {
    return (
      <select
        aria-label={t('database.value')}
        className={selectClass}
        value={String(value)}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">—</option>
        {model.members.map((m) => (
          <option key={m.userId} value={m.userId}>
            {m.name}
          </option>
        ))}
      </select>
    );
  }
  if (type === 'checkbox') {
    return (
      <select
        aria-label={t('database.value')}
        className={selectClass}
        value={value === true || value === 'true' ? 'true' : 'false'}
        onChange={(e) => onChange(e.target.value === 'true')}
      >
        <option value="true">{t('database.yes')}</option>
        <option value="false">{t('database.no')}</option>
      </select>
    );
  }
  const isDate = type === 'date' || type === 'created_time' || type === 'updated_time';
  return (
    <input
      aria-label={t('database.value')}
      type={isDate ? 'date' : type === 'number' ? 'number' : 'text'}
      className={cn(selectClass, 'w-32 flex-1')}
      value={String(value)}
      onChange={(e) =>
        onChange(
          type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value,
        )
      }
    />
  );
}
