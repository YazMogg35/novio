import { router } from 'expo-router';
import { Alert } from 'react-native';
import { t } from '@/lib/i18n';
import { errorText, useAuthed } from '@/lib/session';
import { loadSettings } from '@/lib/storage';

/**
 * Notes created here and not left yet. Kept in memory, never read from the address of the screen:
 * a link opened in the app must not be able to mark a page as "new, discard if empty".
 */
const freshNotes = new Set<string>();
export const isFreshNote = (id: string) => freshNotes.has(id);
export const forgetFreshNote = (id: string) => freshNotes.delete(id);

/**
 * Creates an empty note (or whiteboard) in the current workspace and opens it. Left without title
 * or content, it is deleted when leaving it (`isFreshNote`, see discardNote).
 */
export function useCreateNote() {
  const { api, online } = useAuthed();
  return async (parentId?: string, kind: 'page' | 'whiteboard' = 'page') => {
    const workspaceId = loadSettings().lastWorkspaceId;
    if (!online || !workspaceId) return Alert.alert(t.createOffline);
    try {
      const page = await api.pages.create(workspaceId, {
        title: '',
        ...(kind === 'whiteboard' ? { kind } : {}),
        ...(parentId ? { parentId } : {}),
      });
      freshNotes.add(page.id);
      router.push({ pathname: '/page/[id]', params: { id: page.id, title: page.title } });
    } catch (err) {
      Alert.alert(errorText(err, t.error));
    }
  };
}
