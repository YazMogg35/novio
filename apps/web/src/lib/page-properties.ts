import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Collection,
  CreateCollectionBody,
  DbProperty,
  UpdateCollectionBody,
} from '@novio/shared';
import { toast } from 'sonner';
import { api, errorMessage } from './api';

export const propKeys = {
  schema: (ws: string) => ['page-properties', ws] as const,
  collections: (ws: string) => ['collections', ws] as const,
};

export const usePageProperties = (ws: string) =>
  useQuery({ queryKey: propKeys.schema(ws), queryFn: () => api.pageProperties.get(ws) });

export const useCollections = (ws: string, enabled = true) =>
  useQuery({
    queryKey: propKeys.collections(ws),
    queryFn: () => api.collections.list(ws),
    enabled,
  });

const onError = (err: unknown) => toast.error(errorMessage(err));

export function usePagePropertiesMutation(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (properties: DbProperty[]) => api.pageProperties.put(ws, { properties }),
    onMutate: async (properties) => {
      await qc.cancelQueries({ queryKey: propKeys.schema(ws) });
      const previous = qc.getQueryData(propKeys.schema(ws));
      qc.setQueryData(propKeys.schema(ws), { properties });
      return { previous };
    },
    onError: (err, _v, context) => {
      if (context?.previous) qc.setQueryData(propKeys.schema(ws), context.previous);
      onError(err);
    },
  });
}

export function useCollectionMutations(ws: string) {
  const qc = useQueryClient();
  const key = propKeys.collections(ws);
  const create = useMutation({
    mutationFn: (body: CreateCollectionBody) => api.collections.create(ws, body),
    onSuccess: (c) => qc.setQueryData<Collection[]>(key, (list = []) => [...list, c]),
    onError,
  });
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateCollectionBody }) =>
      api.collections.update(id, body),
    onMutate: async ({ id, body }) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<Collection[]>(key);
      qc.setQueryData<Collection[]>(key, (list = []) =>
        list.map((c) => (c.id === id ? { ...c, ...body } : c)),
      );
      return { previous };
    },
    onError: (err, _v, context) => {
      if (context?.previous) qc.setQueryData(key, context.previous);
      onError(err);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.collections.remove(id),
    onSuccess: (_r, id) =>
      qc.setQueryData<Collection[]>(key, (list = []) => list.filter((c) => c.id !== id)),
    onError,
  });
  return { create, update, remove };
}
