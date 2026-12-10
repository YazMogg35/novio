// A page: the BlockNote editor (apps/web embed build) in a WebView, talking to the app through
// messages (see EmbedToNative / NativeToEmbed in @novio/shared). The Yjs state is kept on the
// device so the page can be read and edited offline; Yjs merges the changes on reconnection.
import type { EmbedConnectionStatus, EmbedInit, EmbedToNative, NativeToEmbed } from '@novio/shared';
import { Ionicons } from '@expo/vector-icons';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentType, type Ref } from 'react';
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  WebView as RNWebView,
  type WebViewMessageEvent,
  type WebViewProps,
} from 'react-native-webview';
import { DatabaseRows, PropertyValues, RowValues } from '@/components/database';
import { useWorkspaceData } from '@/lib/workspace-data';
import { FolderContents } from '@/components/folder';
import { Button, Centered, OfflineBanner, Screen } from '@/components/ui';
import { forgetFreshNote, isFreshNote } from '@/lib/create-note';
import { discardNote, useTrashPage } from '@/lib/page-actions';
import { withPageId } from '@/lib/route-guard';
import { loadEditorHtml } from '@/lib/editor-html';
import { locale, t } from '@/lib/i18n';
import { pageWebUrl } from '@/lib/logic';
import { errorText, useAuthed } from '@/lib/session';
import type { CachedPage } from '@/lib/storage';
import { usePalette } from '@/lib/theme';

interface WebViewHandle {
  injectJavaScript(script: string): void;
}
// The published typings declare a function component without the ref the native views accept.
const WebView = RNWebView as unknown as ComponentType<WebViewProps & { ref?: Ref<WebViewHandle> }>;

/**
 * The editor page starts with its light theme (white) until the native side sends the theme:
 * force the app's background and colour scheme from the very first paint (the colour scheme also
 * decides the iOS keyboard's appearance, white otherwise while the page is still light).
 */
const backgroundScript = (color: string, scheme: 'light' | 'dark') =>
  `(function(){var s=document.createElement('style');s.textContent='html,body{background:'+${JSON.stringify(color)}+' !important}html{color-scheme:${scheme}}';document.documentElement.appendChild(s);})();true;`;

export default withPageId(PageScreen);

function PageScreen() {
  const { id, title: initialTitle } = useLocalSearchParams<{ id: string; title?: string }>();
  const { api, cache, user, online, serverUrl } = useAuthed();
  // A note just created with the "new" button stays empty until the editor says otherwise.
  const fresh = useRef(isFreshNote(id)).current;
  const empty = useRef(fresh);
  const c = usePalette();
  const web = useRef<WebViewHandle>(null);
  const [loaded, setLoaded] = useState<{ file: string; html: string } | null>(null);
  const [meta, setMeta] = useState<CachedPage | null>(() => cache.page.get(id));
  const [title, setTitle] = useState(initialTitle ?? meta?.title ?? '');
  const [status, setStatus] = useState<EmbedConnectionStatus>('connecting');
  const [error, setError] = useState(false);
  // The editor stays hidden until it has loaded: a WebView is white before that (flash in dark mode).
  const [shown, setShown] = useState(false);
  const workspaceData = useWorkspaceData(meta?.workspaceId ?? null);
  const [attempt, setAttempt] = useState(0);
  // Server state used by the page menu (favorite, lock, access).
  const [details, setDetails] = useState<{
    isFavorite: boolean;
    locked: boolean;
    canEdit: boolean;
  } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 3000);
    return () => clearTimeout(timer);
  }, []);

  // Leaving a new note without title or content deletes it.
  useEffect(
    () => () => {
      forgetFreshNote(id);
      if (!empty.current) return;
      cache.docState.remove(id);
      void discardNote(api, id);
    },
    [api, cache, id],
  );

  // Text editor, or the whiteboard file for a whiteboard page.
  const embedFile = meta?.kind === 'whiteboard' ? 'whiteboard' : 'editor';
  useEffect(() => {
    loadEditorHtml(embedFile).then(
      (html) => setLoaded({ file: embedFile, html }),
      () => setError(true),
    );
  }, [attempt, embedFile]);
  // Never the text editor for a whiteboard (or the reverse) while the right file loads.
  const html = loaded?.file === embedFile ? loaded.html : null;

  // Page details (title, access): from the server when online, else from the cache. Reloaded when
  // the screen comes back into view (after the share or info sheet).
  const fetchPage = useCallback(() => {
    if (!online) return;
    let cancelled = false;
    api.pages.get(id).then(
      (page) => {
        if (cancelled) return;
        const next = {
          title: page.title,
          workspaceId: page.workspaceId,
          readOnly: page.access !== 'edit' || page.locked,
          kind: page.kind,
          parentId: page.parentId,
          values: page.values,
        };
        cache.page.set(id, next);
        setMeta(next);
        setTitle(page.title);
        setDetails({
          isFavorite: page.isFavorite,
          locked: page.locked,
          canEdit: page.access === 'edit',
        });
      },
      () => !cancelled && setMeta((m) => m),
    );
    return () => {
      cancelled = true;
    };
  }, [api, cache, id, online]);
  useFocusEffect(fetchPage);

  const send = (message: NativeToEmbed) =>
    web.current?.injectJavaScript(`window.__novioReceive(${JSON.stringify(message)});true;`);

  useEffect(() => {
    send({ type: 'online', online });
  }, [online]);
  useEffect(() => {
    send({ type: 'theme', theme: c.scheme === 'light' ? 'light' : 'dark' });
  }, [c.scheme]);

  const onMessage = async (event: WebViewMessageEvent) => {
    let message: EmbedToNative;
    try {
      message = JSON.parse(event.nativeEvent.data) as EmbedToNative;
    } catch {
      return;
    }
    switch (message.type) {
      case 'ready': {
        setShown(true);
        if (!meta) return;
        const init: EmbedInit = {
          type: 'init',
          pageId: id,
          workspaceId: meta.workspaceId,
          title,
          readOnly: meta.readOnly,
          theme: c.scheme === 'light' ? 'light' : 'dark',
          locale,
          user,
          state: cache.docState.get(id),
          online,
          kind: meta.kind === 'whiteboard' ? 'whiteboard' : 'page',
        };
        send(init);
        break;
      }
      case 'token-request': {
        const ok = message.force ? await api.refresh() : true;
        const token = ok ? await api.ensureAccessToken() : null;
        send({ type: 'token', requestId: message.requestId, token });
        break;
      }
      case 'state':
        if (message.pageId === id) cache.docState.set(id, message.state);
        break;
      case 'empty':
        if (fresh && message.pageId === id) empty.current = message.empty;
        break;
      case 'status':
        setStatus(message.status);
        break;
      case 'title':
        setTitle(message.title);
        if (meta) cache.page.set(id, { ...meta, title: message.title });
        break;
      case 'open-page':
        router.push({ pathname: '/page/[id]', params: { id: message.pageId } });
        break;
      case 'error':
        console.warn('[editor]', message.message);
        break;
    }
  };

  const trash = useTrashPage();
  const act = (action: () => Promise<unknown>) =>
    void action().then(fetchPage, (err: unknown) => Alert.alert(errorText(err, t.error)));

  const openMenu = () => {
    if (!online || !meta || !details) return Alert.alert(t.needsConnection);
    const items: { label: string; destructive?: boolean; run: () => void }[] = [
      {
        label: details.isFavorite ? t.removeFavorite : t.addFavorite,
        run: () =>
          act(() =>
            details.isFavorite ? api.pages.removeFavorite(id) : api.pages.addFavorite(id),
          ),
      },
      { label: t.pageInfo, run: () => router.push({ pathname: '/page-info', params: { id } }) },
      {
        label: t.sharePageLink,
        run: () => {
          const url = pageWebUrl(serverUrl, { id, workspaceId: meta.workspaceId });
          void Share.share({ url, message: url });
        },
      },
    ];
    if (details.canEdit) {
      items.push(
        {
          label: details.locked ? t.unlock : t.lock,
          run: () => act(() => api.pages.update(id, { locked: !details.locked })),
        },
        {
          label: t.duplicate,
          run: () =>
            act(async () => {
              const copy = await api.pages.duplicate(id);
              router.push({ pathname: '/page/[id]', params: { id: copy.id, title: copy.title } });
            }),
        },
        {
          label: t.moveToTrash,
          destructive: true,
          run: () =>
            trash({ id, title }, () => {
              empty.current = false;
              router.back();
            }),
        },
      );
    }
    const labels = items.map((i) => i.label);
    if (Platform.OS === 'ios') {
      const destructive = items.findIndex((i) => i.destructive);
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [...labels, t.cancel],
          cancelButtonIndex: labels.length,
          ...(destructive >= 0 ? { destructiveButtonIndex: destructive } : {}),
          title: title || t.untitled,
        },
        (i) => items[i]?.run(),
      );
    } else {
      Alert.alert(title || t.untitled, undefined, [
        ...items.map((i) => ({
          text: i.label,
          style: i.destructive ? ('destructive' as const) : ('default' as const),
          onPress: i.run,
        })),
        { text: t.cancel, style: 'cancel' as const },
      ]);
    }
  };

  const header = (
    <Stack.Screen
      options={{
        title: title || t.untitled,
        headerRight: online
          ? () => (
              <View style={styles.headerActions}>
                <Pressable
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel={t.share}
                  onPress={() => router.push({ pathname: '/page-share', params: { id } })}
                >
                  <Ionicons name="share-outline" size={22} color={c.text} />
                </Pressable>
                <Pressable
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel={t.pageActions}
                  onPress={openMenu}
                >
                  <Ionicons name="ellipsis-horizontal" size={22} color={c.text} />
                </Pressable>
              </View>
            )
          : undefined,
      }}
    />
  );
  if (error) {
    return (
      <Screen>
        {header}
        <Centered>
          <Text style={{ color: c.text, marginBottom: 12 }}>{t.error}</Text>
          <Button title={t.retry} onPress={() => (setError(false), setAttempt((a) => a + 1))} />
        </Centered>
      </Screen>
    );
  }
  if (meta?.kind === 'folder') {
    return (
      <Screen>
        {header}
        {!online && <OfflineBanner text={t.offlineCached} />}
        <FolderContents folderId={id} workspaceId={meta.workspaceId} />
      </Screen>
    );
  }
  // A database is shown as the list of its rows (native, cached for offline use).
  if (meta?.kind === 'database') {
    return (
      <Screen>
        {header}
        {!online && <OfflineBanner text={t.offlineCached} />}
        <DatabaseRows databaseId={id} />
      </Screen>
    );
  }
  // Offline and never opened on this device: nothing to show.
  if (!online && (!meta || !cache.docState.get(id))) {
    return (
      <Screen>
        {header}
        <OfflineBanner />
        <Centered>
          <Text style={[styles.message, { color: c.muted }]}>{t.pageUnavailableOffline}</Text>
        </Centered>
      </Screen>
    );
  }
  if (!html || !meta) {
    return (
      <Screen>
        {header}
        <Centered>
          <ActivityIndicator color={c.primary} />
        </Centered>
      </Screen>
    );
  }

  return (
    <Screen>
      {header}
      {!online ? (
        <OfflineBanner />
      ) : status === 'disconnected' ? (
        <OfflineBanner text={t.connecting} />
      ) : null}
      {meta.kind === 'db_row' && meta.parentId ? (
        <RowValues databaseId={meta.parentId} rowId={id} />
      ) : meta.values ? (
        <PropertyValues
          properties={workspaceData.properties}
          row={{
            id,
            title,
            icon: null,
            position: '',
            values: meta.values,
            createdBy: '',
            lastEditedBy: null,
            createdAt: '',
            updatedAt: '',
          }}
        />
      ) : null}
      <WebView
        key={meta.readOnly ? 'read' : 'edit'}
        ref={web}
        style={{ backgroundColor: c.background, opacity: shown ? 1 : 0 }}
        containerStyle={{ backgroundColor: c.background }}
        injectedJavaScriptBeforeContentLoaded={backgroundScript(
          c.background,
          c.scheme === 'light' ? 'light' : 'dark',
        )}
        // Same origin as the server: API and WebSocket requests need no CORS.
        source={{ html, baseUrl: serverUrl }}
        originWhitelist={['*']}
        onMessage={(e) => void onMessage(e)}
        javaScriptEnabled
        domStorageEnabled
        keyboardDisplayRequiresUserAction={false}
        hideKeyboardAccessoryView
        setSupportMultipleWindows={false}
        allowsBackForwardNavigationGestures={false}
        onShouldStartLoadWithRequest={(req) => {
          const internal =
            req.url === serverUrl ||
            req.url === `${serverUrl}/` ||
            req.url.startsWith('about:') ||
            req.url.startsWith('data:') ||
            req.url.startsWith('blob:');
          if (internal) return true;
          // Links clicked in the page open in the browser: web, mail and phone links only (never
          // a link into an app, this one included), and not for a frame inside the page.
          if (req.isTopFrame !== false && /^(https?|mailto|tel):/i.test(req.url))
            void Linking.openURL(req.url);
          return false;
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  message: { textAlign: 'center', fontSize: 15 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 18, paddingHorizontal: 4 },
});
