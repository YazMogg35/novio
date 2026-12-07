import { dbPropertyType, type DbColor, type DbProperty, type DbView } from '@novio/shared';
import { ArrowDown, ArrowUp, EyeOff, GripVertical, Plus, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { newOption } from './cell';
import { COLOR_ORDER, OPTION_COLORS } from './colors';
import type { ViewModel } from './use-database-model';

export const PROPERTY_TYPES = dbPropertyType.options;

/** Header menu of a property: name, type, options, sort, hide, delete. */
export function PropertyMenu({
  prop,
  view,
  model,
  children,
}: {
  prop: DbProperty;
  view: DbView;
  model: ViewModel;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(prop.name);
  const save = (patch: Partial<DbProperty>) => model.updateProperty({ ...prop, ...patch });
  const choices = prop.type === 'select' || prop.type === 'multi_select';

  const sortBy = (direction: 'asc' | 'desc') => {
    model.updateView({ ...view, sorts: [{ propertyId: prop.id, direction }] });
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setName(prop.name);
        else if (name.trim() && name.trim() !== prop.name) save({ name: name.trim() });
      }}
    >
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-1 p-2">
        <input
          aria-label={t('database.propertyName')}
          className="w-full rounded border bg-background px-2 py-1 text-sm"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && setOpen(false)}
        />
        <label className="flex items-center justify-between gap-2 px-1 py-1 text-sm">
          <span className="text-muted-foreground">{t('database.propertyType')}</span>
          <select
            aria-label={t('database.propertyType')}
            className="rounded border bg-background px-1 py-0.5 text-sm"
            disabled={model.isFixedProperty(prop.id)}
            value={prop.type}
            onChange={(e) => {
              const type = e.target.value as DbProperty['type'];
              save({
                type,
                options:
                  type === 'select' || type === 'multi_select'
                    ? (prop.options ?? [])
                    : prop.options,
              });
            }}
          >
            {PROPERTY_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`database.types.${type}`)}
              </option>
            ))}
          </select>
        </label>
        {prop.type === 'number' && (
          <label className="flex items-center justify-between gap-2 px-1 py-1 text-sm">
            <span className="text-muted-foreground">{t('database.format')}</span>
            <select
              aria-label={t('database.format')}
              className="rounded border bg-background px-1 py-0.5 text-sm"
              value={prop.numberFormat ?? 'number'}
              onChange={(e) => save({ numberFormat: e.target.value as DbProperty['numberFormat'] })}
            >
              <option value="number">1 234,5</option>
              <option value="percent">%</option>
              <option value="euro">€</option>
              <option value="dollar">$</option>
            </select>
          </label>
        )}
        {choices && <OptionsEditor prop={prop} onChange={(options) => save({ options })} />}
        <div className="my-1 border-t" />
        <MenuButton onClick={() => sortBy('asc')} icon={<ArrowUp />}>
          {t('database.ascending')}
        </MenuButton>
        <MenuButton onClick={() => sortBy('desc')} icon={<ArrowDown />}>
          {t('database.descending')}
        </MenuButton>
        <MenuButton
          icon={<EyeOff />}
          onClick={() => {
            model.updateView({ ...view, hiddenProperties: [...view.hiddenProperties, prop.id] });
            setOpen(false);
          }}
        >
          {t('database.hideInView')}
        </MenuButton>
        {!model.isFixedProperty(prop.id) && (
          <MenuButton
            danger
            icon={<Trash2 />}
            onClick={() => {
              if (window.confirm(t('database.deletePropertyConfirm', { name: prop.name }))) {
                model.deleteProperty(prop.id);
                setOpen(false);
              }
            }}
          >
            {t('database.deleteProperty')}
          </MenuButton>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function MenuButton({
  icon,
  children,
  onClick,
  danger,
}: {
  icon?: ReactNode;
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted [&_svg]:size-4 [&_svg]:opacity-70',
        danger && 'text-destructive',
      )}
    >
      {icon}
      {children}
    </button>
  );
}

function OptionsEditor({
  prop,
  onChange,
}: {
  prop: DbProperty;
  onChange: (options: NonNullable<DbProperty['options']>) => void;
}) {
  const { t } = useTranslation();
  const options = prop.options ?? [];
  const [draft, setDraft] = useState('');
  const [dragged, setDragged] = useState<number | null>(null);
  const add = () => {
    const name = draft.trim();
    if (!name || options.some((o) => o.name === name)) return;
    onChange([...options, newOption(prop, name)]);
    setDraft('');
  };
  return (
    <div className="space-y-1 px-1">
      <div className="text-xs text-muted-foreground">{t('database.options')}</div>
      {options.map((o, i) => (
        <div
          key={o.id}
          className="flex items-center gap-1"
          draggable
          onDragStart={() => setDragged(i)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={() => {
            if (dragged === null || dragged === i) return;
            const next = [...options];
            const [moved] = next.splice(dragged, 1);
            next.splice(i, 0, moved!);
            onChange(next);
            setDragged(null);
          }}
        >
          <GripVertical className="size-3.5 cursor-grab opacity-40" />
          <input
            aria-label={t('database.options')}
            defaultValue={o.name}
            className={cn(
              'min-w-0 flex-1 rounded px-1.5 py-0.5 text-xs outline-none',
              OPTION_COLORS[o.color],
            )}
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name && name !== o.name)
                onChange(options.map((x) => (x.id === o.id ? { ...x, name } : x)));
            }}
          />
          <select
            aria-label={t('database.color')}
            className="w-6 appearance-none rounded bg-transparent text-center text-xs"
            value={o.color}
            onChange={(e) =>
              onChange(
                options.map((x) =>
                  x.id === o.id ? { ...x, color: e.target.value as DbColor } : x,
                ),
              )
            }
            title={t(`database.colors.${o.color}`)}
          >
            {COLOR_ORDER.map((c) => (
              <option key={c} value={c}>
                {t(`database.colors.${c}`)}
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-label={t('database.remove')}
            onClick={() => onChange(options.filter((x) => x.id !== o.id))}
            className="opacity-50 hover:opacity-100"
          >
            <Trash2 className="size-3.5" />
          </button>
        </div>
      ))}
      <div className="flex items-center gap-1">
        <Plus className="size-3.5 opacity-50" />
        <input
          aria-label={t('database.addOption')}
          placeholder={t('database.addOption')}
          className="min-w-0 flex-1 bg-transparent px-1 py-0.5 text-sm outline-none"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
          onBlur={add}
        />
      </div>
    </div>
  );
}
