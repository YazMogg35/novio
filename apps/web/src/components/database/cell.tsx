import {
  cellValue,
  shortId,
  type DbProperty,
  type DbRow,
  type DbSelectOption,
  type DbValue,
  type Member,
} from '@novio/shared';
import { Check, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { COLOR_ORDER, OPTION_COLORS } from './colors';

export function OptionTag({ option, onRemove }: { option: DbSelectOption; onRemove?: () => void }) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 truncate rounded px-1.5 py-0.5 text-xs leading-4',
        OPTION_COLORS[option.color],
      )}
    >
      <span className="truncate">{option.name}</span>
      {onRemove && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="opacity-60 hover:opacity-100"
          aria-label="×"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

export function useFormatDate() {
  const { i18n } = useTranslation();
  return (value: string) => {
    const hasTime = value.length > 10;
    const d = hasTime ? new Date(value) : new Date(`${value.slice(0, 10)}T00:00:00`);
    if (Number.isNaN(d.getTime())) return value;
    return new Intl.DateTimeFormat(i18n.language, {
      dateStyle: 'medium',
      ...(hasTime ? { timeStyle: 'short' } : {}),
    }).format(d);
  };
}

function formatNumber(prop: DbProperty, n: number, locale: string) {
  switch (prop.numberFormat) {
    case 'percent':
      return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 }).format(
        n / 100,
      );
    case 'euro':
      return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(n);
    case 'dollar':
      return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' }).format(n);
    default:
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(n);
  }
}

/** Read-only rendering of a value (cards, calendar, read-only cells). */
export function CellDisplay({
  prop,
  row,
  members,
}: {
  prop: DbProperty;
  row: DbRow;
  members?: Member[];
}) {
  const { t, i18n } = useTranslation();
  const formatDate = useFormatDate();
  const value = cellValue(row, prop.id, prop);
  if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) return null;
  // A value kept from before a type change is shown as text until it is edited.
  const fits =
    prop.type === 'number'
      ? typeof value === 'number'
      : prop.type === 'checkbox'
        ? typeof value === 'boolean'
        : prop.type === 'multi_select'
          ? Array.isArray(value)
          : typeof value === 'string';
  if (!fits) {
    return (
      <span className="text-muted-foreground">
        {Array.isArray(value) ? value.join(', ') : String(value)}
      </span>
    );
  }
  switch (prop.type) {
    case 'select': {
      const option = prop.options?.find((o) => o.id === value);
      return option ? <OptionTag option={option} /> : null;
    }
    case 'multi_select':
      return (
        <span className="flex flex-wrap gap-1">
          {(value as string[]).map((id) => {
            const option = prop.options?.find((o) => o.id === id);
            return option ? <OptionTag key={id} option={option} /> : null;
          })}
        </span>
      );
    case 'checkbox':
      return value === true ? (
        <span className="inline-flex size-4 items-center justify-center rounded bg-primary text-primary-foreground">
          <Check className="size-3" />
        </span>
      ) : null;
    case 'number':
      return (
        <span className="tabular-nums">{formatNumber(prop, value as number, i18n.language)}</span>
      );
    case 'date':
    case 'created_time':
    case 'updated_time':
      return <span>{formatDate(String(value))}</span>;
    case 'url':
      return (
        <a
          href={String(value)}
          target="_blank"
          rel="noreferrer noopener"
          className="truncate text-primary underline-offset-2 hover:underline"
          onClick={(e) => e.stopPropagation()}
        >
          {String(value).replace(/^https?:\/\//, '')}
        </a>
      );
    case 'email':
      return (
        <a
          href={`mailto:${String(value)}`}
          className="truncate underline-offset-2 hover:underline"
          onClick={(e) => e.stopPropagation()}
        >
          {String(value)}
        </a>
      );
    case 'person': {
      const m = members?.find((x) => x.userId === value);
      return <PersonChip name={m?.name ?? t('database.empty')} />;
    }
    default:
      return <span className="whitespace-pre-wrap break-words">{String(value)}</span>;
  }
}

function PersonChip({ name }: { name: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="flex size-5 items-center justify-center rounded-full bg-primary/15 text-[10px] font-semibold text-primary">
        {name.charAt(0).toUpperCase()}
      </span>
      <span className="truncate">{name}</span>
    </span>
  );
}

export interface CellProps {
  prop: DbProperty;
  row: DbRow;
  editable: boolean;
  members?: Member[];
  onChange: (value: DbValue) => void;
  /** Adds an option to a select property and returns it (select / multi-select editors). */
  onCreateOption?: (prop: DbProperty, name: string) => DbSelectOption;
  className?: string;
}

/** Editable cell: inline input for text-like values, popovers for choices, dates and people. */
export function Cell(props: CellProps) {
  const { prop, row, editable, className } = props;
  const base = cn('flex min-h-8 w-full items-center px-2 py-1 text-sm', className);
  if (!editable || prop.type === 'created_time' || prop.type === 'updated_time') {
    return (
      <div className={base}>
        <CellDisplay prop={prop} row={row} members={props.members} />
      </div>
    );
  }
  switch (prop.type) {
    case 'checkbox':
      return (
        <div className={base}>
          <input
            type="checkbox"
            aria-label={prop.name}
            className="size-4 accent-primary"
            checked={row.values[prop.id] === true}
            onChange={(e) => props.onChange(e.target.checked)}
          />
        </div>
      );
    case 'select':
    case 'multi_select':
      return <SelectCell {...props} className={base} />;
    case 'date':
      return <DateCell {...props} className={base} />;
    case 'person':
      return <PersonCell {...props} className={base} />;
    default:
      return <TextCell {...props} className={base} />;
  }
}

function TextCell({ prop, row, onChange, className, members }: CellProps) {
  const [editing, setEditing] = useState(false);
  const value = row.values[prop.id];
  const [draft, setDraft] = useState('');
  const commit = () => {
    setEditing(false);
    const text = draft.trim();
    if (prop.type === 'number') {
      const n = Number(text.replace(',', '.'));
      if (text === '') onChange(null);
      else if (Number.isFinite(n) && n !== value) onChange(n);
    } else if (text !== (value ?? '')) onChange(text || null);
  };
  if (editing) {
    return (
      <div className={className}>
        <input
          autoFocus
          aria-label={prop.name}
          type={prop.type === 'number' ? 'text' : prop.type === 'email' ? 'email' : 'text'}
          inputMode={prop.type === 'number' ? 'decimal' : undefined}
          className="w-full bg-transparent outline-none"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') setEditing(false);
          }}
        />
      </div>
    );
  }
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={prop.name}
      className={cn(className, 'cursor-text')}
      onClick={() => {
        setDraft(value === null || value === undefined ? '' : String(value));
        setEditing(true);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          setDraft(value === null || value === undefined ? '' : String(value));
          setEditing(true);
        }
      }}
    >
      <CellDisplay prop={prop} row={row} members={members} />
    </div>
  );
}

function CellPopover({
  label,
  trigger,
  children,
  className,
  width = 'w-64',
}: {
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  className?: string;
  width?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <div
          role="button"
          tabIndex={0}
          aria-label={label}
          className={cn(className, 'cursor-pointer')}
        >
          {trigger}
        </div>
      </PopoverTrigger>
      <PopoverContent align="start" className={cn(width, 'p-1')}>
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

function SelectCell({ prop, row, onChange, onCreateOption, className, members }: CellProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const multi = prop.type === 'multi_select';
  const raw = row.values[prop.id];
  const selected: string[] = multi
    ? ((raw as string[] | undefined) ?? [])
    : typeof raw === 'string'
      ? [raw]
      : [];
  const options = prop.options ?? [];
  const matches = options.filter((o) => o.name.toLowerCase().includes(query.trim().toLowerCase()));
  const exact = options.some((o) => o.name.toLowerCase() === query.trim().toLowerCase());

  const choose = (id: string, close: () => void) => {
    if (multi) {
      onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    } else {
      onChange(selected[0] === id ? null : id);
      close();
    }
    setQuery('');
  };

  return (
    <CellPopover
      label={prop.name}
      className={className}
      trigger={<CellDisplay prop={prop} row={row} members={members} />}
    >
      {(close) => (
        <div>
          <div className="flex flex-wrap gap-1 border-b p-1.5">
            {selected.map((id) => {
              const option = options.find((o) => o.id === id);
              return option ? (
                <OptionTag
                  key={id}
                  option={option}
                  onRemove={() => onChange(multi ? selected.filter((x) => x !== id) : null)}
                />
              ) : null;
            })}
            <input
              autoFocus
              aria-label={t('database.optionPlaceholder')}
              placeholder={t('database.optionPlaceholder')}
              className="min-w-24 flex-1 bg-transparent px-1 text-sm outline-none"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || !query.trim()) return;
                e.preventDefault();
                const found = options.find(
                  (o) => o.name.toLowerCase() === query.trim().toLowerCase(),
                );
                if (found) choose(found.id, close);
                else if (onCreateOption) choose(onCreateOption(prop, query.trim()).id, close);
              }}
            />
          </div>
          <div role="listbox" className="max-h-64 overflow-y-auto py-1">
            {matches.map((o) => (
              <button
                key={o.id}
                type="button"
                role="option"
                aria-selected={selected.includes(o.id)}
                onClick={() => choose(o.id, close)}
                className="flex w-full items-center justify-between rounded px-2 py-1 text-left hover:bg-muted"
              >
                <OptionTag option={o} />
                {selected.includes(o.id) && <Check className="size-3.5 opacity-60" />}
              </button>
            ))}
            {query.trim() && !exact && onCreateOption && (
              <button
                type="button"
                onClick={() => choose(onCreateOption(prop, query.trim()).id, close)}
                className="w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
              >
                {t('database.createOption', { name: query.trim() })}
              </button>
            )}
          </div>
        </div>
      )}
    </CellPopover>
  );
}

function DateCell({ prop, row, onChange, className, members }: CellProps) {
  const { t } = useTranslation();
  const value = typeof row.values[prop.id] === 'string' ? (row.values[prop.id] as string) : '';
  const day = value.slice(0, 10);
  const time = value.length > 10 ? value.slice(11, 16) : '';
  return (
    <CellPopover
      label={prop.name}
      className={className}
      trigger={<CellDisplay prop={prop} row={row} members={members} />}
    >
      {(close) => (
        <div className="space-y-2 p-2">
          <input
            type="date"
            autoFocus
            aria-label={prop.name}
            className="w-full rounded border bg-background px-2 py-1 text-sm"
            value={day}
            onChange={(e) =>
              onChange(
                e.target.value ? (time ? `${e.target.value}T${time}` : e.target.value) : null,
              )
            }
          />
          <input
            type="time"
            aria-label={t('database.time')}
            disabled={!day}
            className="w-full rounded border bg-background px-2 py-1 text-sm"
            value={time}
            onChange={(e) => onChange(e.target.value ? `${day}T${e.target.value}` : day)}
          />
          <button
            type="button"
            className="w-full rounded px-2 py-1 text-left text-sm text-muted-foreground hover:bg-muted"
            onClick={() => {
              onChange(null);
              close();
            }}
          >
            {t('database.clear')}
          </button>
        </div>
      )}
    </CellPopover>
  );
}

function PersonCell({ prop, row, onChange, className, members = [] }: CellProps) {
  const { t } = useTranslation();
  const value = row.values[prop.id];
  return (
    <CellPopover
      label={prop.name}
      className={className}
      trigger={<CellDisplay prop={prop} row={row} members={members} />}
    >
      {(close) => (
        <div role="listbox" className="max-h-64 overflow-y-auto py-1">
          {members.map((m) => (
            <button
              key={m.userId}
              type="button"
              role="option"
              aria-selected={value === m.userId}
              onClick={() => {
                onChange(value === m.userId ? null : m.userId);
                close();
              }}
              className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-sm hover:bg-muted"
            >
              <PersonChip name={m.name} />
              {value === m.userId && <Check className="size-3.5 opacity-60" />}
            </button>
          ))}
          {value ? (
            <button
              type="button"
              className="w-full rounded px-2 py-1 text-left text-sm text-muted-foreground hover:bg-muted"
              onClick={() => {
                onChange(null);
                close();
              }}
            >
              {t('database.clear')}
            </button>
          ) : null}
        </div>
      )}
    </CellPopover>
  );
}

/** New option with the next colour of the palette. */
export function newOption(prop: DbProperty, name: string): DbSelectOption {
  const used = prop.options?.length ?? 0;
  return {
    id: shortId(),
    name: name.slice(0, 100),
    color: COLOR_ORDER[(used + 5) % COLOR_ORDER.length]!,
  };
}
