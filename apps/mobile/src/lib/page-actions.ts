// Page removal from the app: moving a page to the trash, and deleting the empty new notes.
// The lists hide removed pages (and their sub-pages) right away, before they reload.
import type { ApiClient, PageSummary } from '@novio/shared';
import { useMemo, useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import { t } from '@/lib/i18n';
import { withoutRemoved } from '@/lib/logic';
import { errorText, useAuthed } from '@/lib/session';

let removed: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function markRemoved(id: string) {
  removed = new Set([...removed, id]);
  listeners.forEach((l) => l());
}

/** Ids of the pages removed during this session. */
export const useRemovedPages = () => useSyncExternalStore(subscribe, () => removed);

/** Pages filtered with the session's removals (re-rendered when a page is removed). */
export function useVisiblePages<T extends Pick<PageSummary, 'id' | 'parentId'>>(pages: T[]): T[] {
  const ids = useRemovedPages();
  return useMemo(() => withoutRemoved(pages, ids), [pages, ids]);
}

/**
 * Deletes an empty new note for good (trash, then permanent deletion). The editor needs a page on
 * the server, so a new note exists while it is open.
 */
export async function discardNote(api: ApiClient, id: string) {
  markRemoved(id);
  try {
    await api.pages.trash(id);
    await api.pages.destroy(id);
  } catch {
    /* left in the trash (or kept) when the server cannot be reached */
  }
}

/** Asks for confirmation, then moves a page (and its sub-pages) to the trash. */
export function useTrashPage() {
  const { api, online } = useAuthed();
  return (page: Pick<PageSummary, 'id' | 'title'>, onDone?: () => void) => {
    if (!online) return Alert.alert(t.trashOffline);
    Alert.alert(t.trashConfirm(page.title || t.untitled), t.trashHint, [
      { text: t.cancel, style: 'cancel' },
      {
        text: t.moveToTrash,
        style: 'destructive',
        onPress: () => {
          api.pages.trash(page.id).then(
            () => {
              markRemoved(page.id);
              onDone?.();
            },
            (err: unknown) => Alert.alert(errorText(err, t.error)),
          );
        },
      },
    ]);
  };
}
