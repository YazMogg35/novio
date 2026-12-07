import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateRowBody, Database, DbRow, DbValues, UpdateDatabaseBody } from '@novio/shared';
import { toast } from 'sonner';
import { api, errorMessage } from './api';
import { keys } from './queries';

export const dbKeys = {
  schema: (id: string) => ['database', id] as const,
  rows: (id: string) => ['database-rows', id] as const,
};

export const useDatabase = (id: string | null | undefined) =>
  useQuery({
    queryKey: dbKeys.schema(id ?? ''),
    queryFn: () => api.databases.get(id!),
    enabled: Boolean(id),
  });

export const useDatabaseRows = (id: string | null | undefined) =>
  useQuery({
    queryKey: dbKeys.rows(id ?? ''),
    queryFn: () => api.databases.rows(id!),
    enabled: Boolean(id),
  });

const onError = (err: unknown) => toast.error(errorMessage(err));

/** Changes to a database and its rows, applied optimistically to the cached lists. */
export function useDatabaseMutations(databaseId: string, workspaceId: string) {
  const qc = useQueryClient();
  const rowsKey = dbKeys.rows(databaseId);
  const schemaKey = dbKeys.schema(databaseId);

  const patchRows = (fn: (rows: DbRow[]) => DbRow[]) => {
    const previous = qc.getQueryData<DbRow[]>(rowsKey);
    if (previous) qc.setQueryData(rowsKey, fn(previous));
    return { previous };
  };
  const rollback = (_e: unknown, _v: unknown, context?: { previous?: DbRow[] }) => {
    if (context?.previous) qc.setQueryData(rowsKey, context.previous);
  };
  const refreshTree = () => qc.invalidateQueries({ queryKey: keys.pages(workspaceId) });

  const updateSchema = useMutation({
    mutationFn: (body: UpdateDatabaseBody) => api.databases.update(databaseId, body),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: schemaKey });
      const previous = qc.getQueryData<Database>(schemaKey);
      if (previous) qc.setQueryData(schemaKey, { ...previous, ...body });
      return { previous };
    },
    onError: (err, _v, context) => {
      if (context?.previous) qc.setQueryData(schemaKey, context.previous);
      onError(err);
    },
    onSuccess: (data) => qc.setQueryData(schemaKey, data),
  });

  const createRow = useMutation({
    mutationFn: (body: CreateRowBody) => api.databases.createRow(databaseId, body),
    onSuccess: (row) => {
      patchRows((rows) => (rows.some((r) => r.id === row.id) ? rows : [...rows, row]));
      void refreshTree();
    },
    onError,
  });

  const updateValues = useMutation({
    mutationFn: ({ rowId, values }: { rowId: string; values: DbValues }) =>
      api.databases.updateValues(rowId, values),
    onMutate: async ({ rowId, values }) => {
      await qc.cancelQueries({ queryKey: rowsKey });
      return patchRows((rows) =>
        rows.map((r) => {
          if (r.id !== rowId) return r;
          const next = Object.fromEntries(
            Object.entries({ ...r.values, ...values }).filter(([, v]) => v !== null),
          );
          return { ...r, values: next };
        }),
      );
    },
    onError: (err, v, context) => {
      rollback(err, v, context);
      onError(err);
    },
  });

  const renameRow = useMutation({
    mutationFn: ({ rowId, title }: { rowId: string; title: string }) =>
      api.pages.update(rowId, { title }),
    onMutate: async ({ rowId, title }) => {
      await qc.cancelQueries({ queryKey: rowsKey });
      return patchRows((rows) => rows.map((r) => (r.id === rowId ? { ...r, title } : r)));
    },
    onError: (err, v, context) => {
      rollback(err, v, context);
      onError(err);
    },
    onSuccess: () => void refreshTree(),
  });

  const moveRow = useMutation({
    mutationFn: ({ rowId, afterId }: { rowId: string; afterId: string | null }) =>
      api.pages.move(rowId, { parentId: databaseId, afterId }),
    onSuccess: () => qc.invalidateQueries({ queryKey: rowsKey }),
    onError,
  });

  const deleteRow = useMutation({
    mutationFn: (rowId: string) => api.pages.trash(rowId),
    onMutate: async (rowId) => {
      await qc.cancelQueries({ queryKey: rowsKey });
      return patchRows((rows) => rows.filter((r) => r.id !== rowId));
    },
    onError: (err, v, context) => {
      rollback(err, v, context);
      onError(err);
    },
    onSuccess: () => {
      void refreshTree();
      void qc.invalidateQueries({ queryKey: keys.trash(workspaceId) });
    },
  });

  return { updateSchema, createRow, updateValues, renameRow, moveRow, deleteRow };
}
