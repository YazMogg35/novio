// Workspace data used by the lists (properties incl. tags, collections, pages), cached offline.
import type { Collection, DbProperty, PageSummary } from '@novio/shared';
import { useCallback, useEffect, useState } from 'react';
import { useVisiblePages } from './page-actions';
import { useAuthed } from './session';

export function useWorkspaceData(workspaceId: string | null) {
  const { api, cache, online, user } = useAuthed();
  const read = useCallback(
    () => ({
      properties: workspaceId
        ? (cache.json.get<DbProperty[]>(`properties-${workspaceId}`) ?? [])
        : [],
      collections: workspaceId
        ? (cache.json.get<Collection[]>(`collections-${workspaceId}`) ?? [])
        : [],
      pages: workspaceId ? (cache.pages.get(workspaceId) ?? []) : ([] as PageSummary[]),
    }),
    [cache, workspaceId],
  );
  const [data, setData] = useState(read);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!online || !workspaceId) return;
    setRefreshing(true);
    try {
      const [props, pages, collections] = await Promise.all([
        api.pageProperties.get(workspaceId),
        api.pages.list(workspaceId),
        // Guests have no collections.
        api.collections.list(workspaceId).catch(() => [] as Collection[]),
      ]);
      cache.json.set(`properties-${workspaceId}`, props.properties);
      cache.json.set(`collections-${workspaceId}`, collections);
      cache.pages.set(workspaceId, pages);
      setData({ properties: props.properties, collections, pages });
    } catch {
      /* keep the cached copy */
    } finally {
      setRefreshing(false);
    }
  }, [api, cache, online, workspaceId]);

  useEffect(() => {
    setData(read());
    void load();
  }, [read, load]);

  // Without the pages moved to the trash from the app (until the list reloads).
  const pages = useVisiblePages(data.pages);
  const tags = data.properties.find((p) => p.id === 'tags')?.options ?? [];
  return { ...data, pages, tags, refreshing, load, user };
}
