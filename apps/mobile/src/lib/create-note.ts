import { router } from 'expo-router';
import { Alert } from 'react-native';
import { t } from '@/lib/i18n';
import { errorText, useAuthed } from '@/lib/session';
import { loadSettings } from '@/lib/storage';

/**
 * Creates an empty note in the current workspace and opens it. Left without title or content, it
 * is deleted when leaving it (`fresh`, see discardNote).
 */
export function useCreateNote() {
  const { api, online } = useAuthed();
  return async (parentId?: string) => {
    const workspaceId = loadSettings().lastWorkspaceId;
    if (!online || !workspaceId) return Alert.alert(t.createOffline);
    try {
      const page = await api.pages.create(workspaceId, {
        title: '',
        ...(parentId ? { parentId } : {}),
      });
      router.push({
        pathname: '/page/[id]',
        params: { id: page.id, title: page.title, fresh: '1' },
      });
    } catch (err) {
      Alert.alert(errorText(err, t.error));
    }
  };
}
