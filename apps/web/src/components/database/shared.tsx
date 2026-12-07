import type { DbRow, DbValues, DbView } from '@novio/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

/** Values that make a new row match the view's "is" filters (select, checkbox, person). */
export function valuesFromFilters(
  view: DbView,
  model: { properties: { id: string; type: string }[] },
): DbValues {
  const values: DbValues = {};
  for (const f of view.filters) {
    const prop = model.properties.find((p) => p.id === f.propertyId);
    if (!prop || f.value === null || f.value === undefined || f.value === '') continue;
    if (f.op === 'equals' && (prop.type === 'select' || prop.type === 'person'))
      values[prop.id] = String(f.value);
    if (f.op === 'equals' && prop.type === 'checkbox')
      values[prop.id] = f.value === true || f.value === 'true';
    if (f.op === 'contains' && prop.type === 'multi_select') values[prop.id] = [String(f.value)];
  }
  return values;
}

export const rowUrl = (workspaceId: string, row: DbRow) => `/w/${workspaceId}/p/${row.id}`;

/** Row title that opens the row page. */
export function RowLink({
  workspaceId,
  row,
  className,
}: {
  workspaceId: string;
  row: DbRow;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <Link to={rowUrl(workspaceId, row)} className={className}>
      {row.icon && <span className="mr-1">{row.icon}</span>}
      {row.title || <span className="text-muted-foreground">{t('database.untitledRow')}</span>}
    </Link>
  );
}

/** Inline title editor (table). */
export function TitleInput({
  row,
  autoFocus,
  onRename,
}: {
  row: DbRow;
  autoFocus?: boolean;
  onRename: (title: string) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(row.title);
  const [last, setLast] = useState(row.title);
  if (row.title !== last) {
    // Renamed elsewhere (realtime refresh).
    setLast(row.title);
    setDraft(row.title);
  }
  const commit = () => {
    if (draft !== row.title) onRename(draft);
  };
  return (
    <input
      aria-label={t('database.name')}
      placeholder={t('database.untitledRow')}
      autoFocus={autoFocus}
      className="min-w-0 flex-1 bg-transparent text-sm font-medium outline-none placeholder:font-normal placeholder:text-muted-foreground/60"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setDraft(row.title);
      }}
    />
  );
}
