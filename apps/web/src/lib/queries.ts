import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreatePageBody,
  InstantiateTemplateBody,
  MovePageBody,
  PageSummary,
  UpdatePageBody,
} from '@novio/shared';
import { toast } from 'sonner';
import { api, errorMessage } from './api';

export const keys = {
  workspaces: ['workspaces'] as const,
  pages: (ws: string) => ['pages', ws] as const,
  favorites: (ws: string) => ['favorites', ws] as const,
  trash: (ws: string) => ['trash', ws] as const,
  page: (id: string) => ['page', id] as const,
};

export const useWorkspaces = () =>
  useQuery({ queryKey: keys.workspaces, queryFn: () => api.workspaces.list() });

export const usePages = (ws: string) =>
  useQuery({ queryKey: keys.pages(ws), queryFn: () => api.pages.list(ws) });

export const useFavorites = (ws: string) =>
  useQuery({
    queryKey: keys.favorites(ws),
    queryFn: () => api.pages.favorites(ws),
    enabled: Boolean(ws),
  });

export const usePage = (id: string) =>
  useQuery({ queryKey: keys.page(id), queryFn: () => api.pages.get(id), retry: false });

/** Invalidates every list that may display page titles/positions. */
function useInvalidateTree(ws: string) {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: keys.pages(ws) }),
      qc.invalidateQueries({ queryKey: keys.favorites(ws) }),
      qc.invalidateQueries({ queryKey: keys.trash(ws) }),
      qc.invalidateQueries({ queryKey: ['library', ws] }),
      // Page details embed the breadcrumb (ancestor titles / positions).
      qc.invalidateQueries({ queryKey: ['page'] }),
    ]);
}

const onError = (err: unknown) => toast.error(errorMessage(err));

/** Pages this client has just trashed or deleted (their page queries would answer 404). */
const recentlyRemoved = new Set<string>();

function markRemoved(id: string) {
  recentlyRemoved.add(id);
  setTimeout(() => recentlyRemoved.delete(id), 15_000);
}

export const wasRemoved = (id: string) => recentlyRemoved.has(id);

/** Page and backlinks queries to reload after a change, except for pages just removed here. */
export function isLivePageQuery(query: { queryKey: readonly unknown[] }): boolean {
  const [kind, id] = query.queryKey;
  return (kind === 'page' || kind === 'backlinks') && !recentlyRemoved.has(id as string);
}

export function usePageMutations(ws: string) {
  const qc = useQueryClient();
  const invalidate = useInvalidateTree(ws);

  const create = useMutation({
    mutationFn: (body: CreatePageBody) => api.pages.create(ws, body),
    onSuccess: invalidate,
    onError,
  });

  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdatePageBody }) => api.pages.update(id, body),
    // Renamed offline: kept (optimistically shown) and sent once the connection is back.
    networkMode: 'online',
    onMutate: ({ id, body }) => {
      // Optimistic title / icon / order update in the sidebar.
      qc.setQueryData<PageSummary[]>(keys.pages(ws), (old) =>
        old?.map((p) =>
          p.id === id
            ? {
                ...p,
                ...('title' in body ? { title: body.title! } : {}),
                ...('icon' in body ? { icon: body.icon ?? null } : {}),
                ...(body.childrenOrder ? { childrenOrder: body.childrenOrder } : {}),
              }
            : p,
        ),
      );
    },
    onSuccess: (page) => {
      qc.setQueryData(keys.page(page.id), page);
      return invalidate();
    },
    onError,
  });

  const move = useMutation({
    mutationFn: ({ id, body }: { id: string; body: MovePageBody }) => api.pages.move(id, body),
    onSuccess: invalidate,
    onError,
  });

  const instantiate = useMutation({
    mutationFn: ({ id, body }: { id: string; body?: InstantiateTemplateBody }) =>
      api.pages.instantiate(id, body),
    onSuccess: invalidate,
    onError,
  });
  const duplicate = useMutation({
    mutationFn: (id: string) => api.pages.duplicate(id),
    onSuccess: invalidate,
    onError,
  });
  const trash = useMutation({
    mutationFn: (id: string) => api.pages.trash(id),
    // Marked before the request: the real-time event can arrive before its response.
    onMutate: markRemoved,
    onSuccess: () => {
      // Lists are reloaded (not awaited: leaving the trashed page must not wait for them), but
      // not the trashed page itself, which would answer 404 while it is still on screen.
      for (const key of [keys.pages(ws), keys.favorites(ws), keys.trash(ws), ['library', ws]])
        void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ predicate: isLivePageQuery });
    },
    onError: (err, id) => {
      recentlyRemoved.delete(id);
      onError(err);
    },
  });
  const restore = useMutation({
    mutationFn: (id: string) => api.pages.restore(id),
    onSuccess: (_d, id) => {
      recentlyRemoved.delete(id);
      return invalidate();
    },
    onError,
  });
  const destroy = useMutation({
    mutationFn: (id: string) => api.pages.destroy(id),
    onMutate: markRemoved,
    onSuccess: invalidate,
    onError: (err, id) => {
      recentlyRemoved.delete(id);
      onError(err);
    },
  });

  const favorite = useMutation({
    mutationFn: ({ id, on }: { id: string; on: boolean }) =>
      on ? api.pages.addFavorite(id) : api.pages.removeFavorite(id),
    onSuccess: (_d, { id }) =>
      Promise.all([invalidate(), qc.invalidateQueries({ queryKey: keys.page(id) })]),
    onError,
  });

  return { create, update, move, duplicate, trash, restore, destroy, favorite, instantiate };
}
