import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  shortId,
  TAGS_PROPERTY,
  type DbProperty,
  type DbPropertyType,
  type DbRow,
  type DbValues,
  type DbView,
  type Member,
  type Page,
  type PageSummary,
} from '@novio/shared';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { usePagePropertiesMutation, usePageProperties } from '@/lib/page-properties';
import { keys, usePages } from '@/lib/queries';
import { newOption } from './cell';
import type { ViewModel } from './use-database-model';

/** Computed columns of "All pages" (not stored in the workspace schema). */
export const CREATED_PROPERTY = '__created';
export const UPDATED_PROPERTY = '__updated';

export const toRow = (p: PageSummary): DbRow => ({
  id: p.id,
  title: p.title,
  icon: p.icon,
  position: p.position,
  values: p.values,
  createdBy: '',
  lastEditedBy: null,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});

/**
 * The workspace's pages as a view model: "All pages", collections, tags, and the properties
 * panel of a page. `onViewChange` receives the edited view (filters, sorts, columns…).
 */
export function usePagesModel(
  workspaceId: string,
  opts: { onViewChange?: (view: DbView) => void; withComputed?: boolean } = {},
): ViewModel & { loading: boolean; canEditSchema: boolean } {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const pages = usePages(workspaceId);
  const schema = usePageProperties(workspaceId);
  const saveSchema = usePagePropertiesMutation(workspaceId);
  const members = useQuery({
    queryKey: ['members', workspaceId],
    queryFn: () => api.workspaces.members(workspaceId),
    staleTime: 60_000,
  });
  const [focusRowId, setFocusRowId] = useState<string | null>(null);
  const [draftRequest, setDraftRequest] = useState(0);
  const schemaSaved = useRef<Promise<unknown>>(Promise.resolve());
  const stored = useMemo(() => schema.data?.properties ?? [], [schema.data]);

  const properties = useMemo<DbProperty[]>(
    () =>
      opts.withComputed
        ? [
            ...stored,
            { id: CREATED_PROPERTY, name: t('database.types.created_time'), type: 'created_time' },
            { id: UPDATED_PROPERTY, name: t('database.types.updated_time'), type: 'updated_time' },
          ]
        : stored,
    [stored, opts.withComputed, t],
  );
  const rows = useMemo(
    () => (pages.data ?? []).filter((p) => p.kind !== 'db_row' && !p.isTemplate).map(toRow),
    [pages.data],
  );

  const save = (next: DbProperty[]) => {
    schemaSaved.current = saveSchema.mutateAsync(next).catch(() => undefined);
    return schemaSaved.current;
  };
  /** Optimistic update of the page lists and the open page. */
  const patchPage = (id: string, fn: (values: DbValues) => DbValues, title?: string) => {
    qc.setQueryData<PageSummary[]>(keys.pages(workspaceId), (list) =>
      list?.map((p) =>
        p.id === id ? { ...p, values: fn(p.values), ...(title !== undefined ? { title } : {}) } : p,
      ),
    );
    qc.setQueryData<Page>(keys.page(id), (p) =>
      p ? { ...p, values: fn(p.values), ...(title !== undefined ? { title } : {}) } : p,
    );
  };
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: keys.pages(workspaceId) });
    void qc.invalidateQueries({ queryKey: ['page'] });
  };
  const fail = (err: unknown) => {
    toast.error(errorMessage(err));
    refresh();
  };
  const uniqueName = (base: string) => {
    const names = new Set(stored.map((p) => p.name));
    let name = base;
    for (let i = 2; names.has(name); i++) name = `${base} ${i}`;
    return name;
  };
  const computed = (id: string) => id === CREATED_PROPERTY || id === UPDATED_PROPERTY;

  return {
    loading: pages.isLoading || schema.isLoading,
    canEditSchema: true,
    properties,
    rows,
    members: (members.data ?? []) as Member[],
    focusRowId,
    draftRequest,
    requestDraft: () => setDraftRequest((n) => n + 1),
    canReorder: false,
    isFixedProperty: (id) => id === TAGS_PROPERTY || computed(id),
    setValue: (rowId, propertyId, value) => {
      patchPage(rowId, (v) => {
        const next = { ...v, [propertyId]: value };
        return Object.fromEntries(Object.entries(next).filter(([, x]) => x !== null));
      });
      // Reloaded once saved: a list fetched meanwhile would bring the old values back.
      void schemaSaved.current.then(() =>
        api.databases.updateValues(rowId, { [propertyId]: value }).then(refresh, fail),
      );
    },
    createRow: async (values = {}, title = '', opts = {}) => {
      await schemaSaved.current;
      const page = await api.pages.create(workspaceId, { title });
      const withValues = Object.keys(values).length
        ? await api.databases.updateValues(page.id, values)
        : null;
      refresh();
      if (opts.focus !== false) setFocusRowId(page.id);
      return withValues ?? toRow({ ...page, values: {} });
    },
    renameRow: (rowId, title) => {
      patchPage(rowId, (v) => v, title);
      api.pages.update(rowId, { title }).then(refresh, fail);
    },
    moveRow: () => {},
    deleteRow: (rowId) => {
      qc.setQueryData<PageSummary[]>(keys.pages(workspaceId), (list) =>
        list?.filter((p) => p.id !== rowId),
      );
      api.pages.trash(rowId).then(refresh, fail);
    },
    addProperty: (type: DbPropertyType = 'text', name?: string) => {
      const prop: DbProperty = {
        id: shortId(),
        name: uniqueName(name ?? t(`database.types.${type}`)),
        type,
        ...(type === 'select' || type === 'multi_select' ? { options: [] } : {}),
      };
      void save([...stored, prop]);
      return prop;
    },
    updateProperty: (prop) => {
      if (computed(prop.id)) return;
      void save(stored.map((p) => (p.id === prop.id ? prop : p)));
    },
    deleteProperty: (id) => {
      if (computed(id) || id === TAGS_PROPERTY) return;
      void save(stored.filter((p) => p.id !== id));
    },
    createOption: (prop, name) => {
      const current = stored.find((p) => p.id === prop.id) ?? prop;
      const option = newOption(current, name);
      void save(
        stored.map((p) =>
          p.id === prop.id ? { ...p, options: [...(p.options ?? []), option] } : p,
        ),
      );
      return option;
    },
    updateView: (view) => opts.onViewChange?.(view),
    addPropertyForView: (view, type) => {
      const prop: DbProperty =
        type === 'select'
          ? {
              id: shortId(),
              name: uniqueName(t('database.defaultProps.status')),
              type: 'select',
              options: [],
            }
          : { id: shortId(), name: uniqueName(t('database.defaultProps.date')), type: 'date' };
      void save([...stored, prop]);
      opts.onViewChange?.({
        ...view,
        ...(type === 'select' ? { groupBy: prop.id } : { dateProperty: prop.id }),
      });
    },
  };
}
