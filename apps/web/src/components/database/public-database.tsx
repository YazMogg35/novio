import { applyView, type DbProperty, type DbRow, type DbValues, type DbView } from '@novio/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { CellDisplay } from './cell';

/** Published database: read-only table of the shared rows (first view's filters, sorts, columns). */
export function PublicDatabase({
  token,
  properties,
  view,
  rows,
}: {
  token: string;
  properties: DbProperty[];
  view: DbView | null;
  rows: DbRow[];
}) {
  const { t } = useTranslation();
  const shown = view ? applyView(rows, properties, view) : rows;
  const columns = properties.filter((p) => !view?.hiddenProperties.includes(p.id));
  return (
    <div className="mt-6 overflow-x-auto" data-testid="public-database">
      <table className="w-max min-w-full border-collapse text-sm">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th className="min-w-56 border-r px-2 py-1.5 font-normal">{t('database.name')}</th>
            {columns.map((p) => (
              <th key={p.id} className="min-w-36 border-r px-2 py-1.5 font-normal">
                {p.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={row.id} className="border-b">
              <td className="border-r px-2 py-1.5 font-medium">
                <Link to={`/s/${token}/${row.id}`} className="hover:underline">
                  {row.icon && <span className="mr-1">{row.icon}</span>}
                  {row.title || t('database.untitledRow')}
                </Link>
              </td>
              {columns.map((p) => (
                <td key={p.id} className="max-w-80 border-r px-2 py-1.5 align-top">
                  <CellDisplay prop={p} row={row} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length === 0 && (
        <p className="px-2 py-3 text-sm text-muted-foreground">{t('database.noRows')}</p>
      )}
    </div>
  );
}

/** Published row: its properties above the document. */
export function PublicRowProperties({
  properties,
  values,
}: {
  properties: DbProperty[];
  values: DbValues;
}) {
  const row: DbRow = {
    id: 'row',
    title: '',
    icon: null,
    position: '',
    values,
    createdBy: '',
    lastEditedBy: null,
    createdAt: '',
    updatedAt: '',
  };
  const filled = properties.filter((p) => values[p.id] !== undefined);
  if (filled.length === 0) return null;
  return (
    <dl className="mt-4 space-y-1 border-b pb-4 text-sm">
      {filled.map((p) => (
        <div key={p.id} className="flex gap-2">
          <dt className="w-40 shrink-0 truncate text-muted-foreground">{p.name}</dt>
          <dd className="min-w-0 flex-1">
            <CellDisplay prop={p} row={row} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
