import { useQuery } from '@tanstack/react-query';
import {
  shortId,
  type DbProperty,
  type DbPropertyType,
  type DbSelectOption,
  type DbValue,
  type DbValues,
  type DbRow,
  type DbView,
  type DbViewType,
  type Member,
} from '@novio/shared';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '@/lib/api';
import { useDatabase, useDatabaseMutations, useDatabaseRows } from '@/lib/databases';
import { newOption } from './cell';

/**
 * What the table / board / calendar views need. Implemented for a database (its rows) and for
 * the workspace's pages ("All pages", collections, tags).
 */
export interface ViewModel {
  properties: DbProperty[];
  rows: DbRow[];
  members: Member[];
  /** Row whose title gets the focus (just created). */
  focusRowId: string | null;
  /** Manual order (drag and drop) is meaningful. */
  canReorder: boolean;
  /** Properties whose type cannot change and that cannot be deleted. */
  isFixedProperty: (id: string) => boolean;
  setValue: (rowId: string, propertyId: string, value: DbValue) => void;
  createRow: (values?: DbValues, title?: string, opts?: { focus?: boolean }) => Promise<DbRow>;
  /** Asks the table view to open its "new row" input (typed title, created on Enter). */
  requestDraft: () => void;
  /** Incremented by requestDraft. */
  draftRequest: number;
  renameRow: (rowId: string, title: string) => void;
  moveRow: (rowId: string, afterId: string | null) => void;
  deleteRow: (rowId: string) => void;
  addProperty: (type?: DbPropertyType, name?: string) => DbProperty;
  updateProperty: (prop: DbProperty) => void;
  deleteProperty: (id: string) => void;
  createOption: (prop: DbProperty, name: string) => DbSelectOption;
  updateView: (view: DbView) => void;
  addPropertyForView: (view: DbView, type: 'select' | 'date') => void;
}

/** Everything the database views need: data and the operations on schema, views and rows. */
export function useDatabaseModel(databaseId: string, workspaceId: string) {
  const { t } = useTranslation();
  const schema = useDatabase(databaseId);
  const rows = useDatabaseRows(databaseId);
  const members = useQuery({
    queryKey: ['members', workspaceId],
    queryFn: () => api.workspaces.members(workspaceId),
    staleTime: 60_000,
  });
  const m = useDatabaseMutations(databaseId, workspaceId);
  // Values that use an option created a moment ago must wait for the schema to be saved.
  const schemaSaved = useRef<Promise<unknown>>(Promise.resolve());
  // Row created from the table or the toolbar: its title gets the focus.
  const [focusRowId, setFocusRowId] = useState<string | null>(null);
  const [draftRequest, setDraftRequest] = useState(0);

  const properties = schema.data?.properties ?? [];
  const views = schema.data?.views ?? [];

  const saveSchema = (body: { properties?: DbProperty[]; views?: DbView[] }) => {
    schemaSaved.current = m.updateSchema.mutateAsync(body).catch(() => undefined);
    return schemaSaved.current;
  };

  const uniqueName = (base: string) => {
    const names = new Set(properties.map((p) => p.name));
    if (!names.has(base)) return base;
    let i = 2;
    while (names.has(`${base} ${i}`)) i++;
    return `${base} ${i}`;
  };

  const cleanViews = (list: DbView[], removedId: string) =>
    list.map((v) => ({
      ...v,
      filters: v.filters.filter((f) => f.propertyId !== removedId),
      sorts: v.sorts.filter((s) => s.propertyId !== removedId),
      hiddenProperties: v.hiddenProperties.filter((id) => id !== removedId),
      groupBy: v.groupBy === removedId ? null : v.groupBy,
      dateProperty: v.dateProperty === removedId ? null : v.dateProperty,
    }));

  return {
    loading: schema.isLoading || rows.isLoading,
    error: schema.isError,
    properties,
    views,
    rows: rows.data ?? [],
    members: (members.data ?? []) as Member[],
    mutations: m,
    canReorder: true,
    isFixedProperty: () => false,
    renameRow: (rowId: string, title: string) => m.renameRow.mutate({ rowId, title }),
    moveRow: (rowId: string, afterId: string | null) => m.moveRow.mutate({ rowId, afterId }),
    deleteRow: (rowId: string) => m.deleteRow.mutate(rowId),

    setValue: (rowId: string, propertyId: string, value: DbValue) =>
      void schemaSaved.current.then(() =>
        m.updateValues.mutate({ rowId, values: { [propertyId]: value } }),
      ),
    setValues: (rowId: string, values: DbValues) =>
      void schemaSaved.current.then(() => m.updateValues.mutate({ rowId, values })),
    focusRowId,
    draftRequest,
    requestDraft: () => setDraftRequest((n) => n + 1),
    createRow: async (values: DbValues = {}, title = '', opts: { focus?: boolean } = {}) => {
      await schemaSaved.current;
      const row = await m.createRow.mutateAsync({ title, values });
      if (opts.focus !== false) setFocusRowId(row.id);
      return row;
    },

    addProperty: (type: DbPropertyType = 'text', name?: string) => {
      const prop: DbProperty = {
        id: shortId(),
        name: uniqueName(name ?? t(`database.types.${type}`)),
        type,
        ...(type === 'select' || type === 'multi_select' ? { options: [] } : {}),
      };
      void saveSchema({ properties: [...properties, prop] });
      return prop;
    },
    updateProperty: (prop: DbProperty) =>
      void saveSchema({ properties: properties.map((p) => (p.id === prop.id ? prop : p)) }),
    deleteProperty: (id: string) =>
      void saveSchema({
        properties: properties.filter((p) => p.id !== id),
        views: cleanViews(views, id),
      }),
    createOption: (prop: DbProperty, name: string): DbSelectOption => {
      const current = properties.find((p) => p.id === prop.id) ?? prop;
      const option = newOption(current, name);
      void saveSchema({
        properties: properties.map((p) =>
          p.id === prop.id ? { ...p, options: [...(p.options ?? []), option] } : p,
        ),
      });
      return option;
    },

    updateView: (view: DbView) =>
      void saveSchema({ views: views.map((v) => (v.id === view.id ? view : v)) }),
    addView: (type: DbViewType) => {
      const view: DbView = {
        id: shortId(),
        name: t(`database.views.${type}`),
        type,
        filters: [],
        sorts: [],
        hiddenProperties: [],
        groupBy:
          type === 'board' ? (properties.find((p) => p.type === 'select')?.id ?? null) : null,
        dateProperty:
          type === 'calendar' ? (properties.find((p) => p.type === 'date')?.id ?? null) : null,
      };
      void saveSchema({ views: [...views, view] });
      return view;
    },
    duplicateView: (view: DbView) => {
      const copy = { ...view, id: shortId(), name: `${view.name} (2)` };
      void saveSchema({ views: [...views, copy] });
      return copy;
    },
    deleteView: (id: string) => void saveSchema({ views: views.filter((v) => v.id !== id) }),
    /** Adds a property and makes the view use it (board grouping, calendar date). */
    addPropertyForView: (view: DbView, type: 'select' | 'date') => {
      const prop: DbProperty =
        type === 'select'
          ? {
              id: shortId(),
              name: uniqueName(t('database.defaultProps.status')),
              type: 'select',
              options: [{ id: shortId(), name: t('database.defaultProps.todo'), color: 'gray' }],
            }
          : { id: shortId(), name: uniqueName(t('database.defaultProps.date')), type: 'date' };
      const updated = {
        ...view,
        ...(type === 'select' ? { groupBy: prop.id } : { dateProperty: prop.id }),
      };
      void saveSchema({
        properties: [...properties, prop],
        views: views.map((v) => (v.id === view.id ? updated : v)),
      });
    },
  };
}

export type DatabaseModel = ReturnType<typeof useDatabaseModel>;

// A database model is a view model.
export const asViewModel = (m: DatabaseModel): ViewModel => m;
