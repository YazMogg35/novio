// Page embedded in the mobile app (WebView): bridge with the app, title and content. Built as two
// single HTML files (main.tsx: text editor, whiteboard.tsx: whiteboard) whose base URL is the
// server, so API and WebSocket requests are same-origin. See EmbedToNative / NativeToEmbed.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  base64ToBytes,
  bytesToBase64,
  type EmbedInit,
  type EmbedToNative,
  type NativeToEmbed,
} from '@novio/shared';
import { StrictMode, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import i18n from '../i18n';
import '../index.css';
import type { ConnectionStatus, LocalDocPersistence } from '@/lib/collab-session';
import { api } from '@/lib/api';
import { StaticAuthProvider } from '@/lib/auth';
import { ThemeProvider, useTheme } from '@/lib/theme';

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(message: string): void };
    __novioReceive?: (message: NativeToEmbed) => void;
  }
}

function post(message: EmbedToNative) {
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message));
  else window.parent.postMessage(message, '*');
}

// Access tokens come from the native side (which holds the refresh token).
let tokenSeq = 0;
const pendingTokens = new Map<number, (token: string | null) => void>();
let cachedToken: { value: string; expiresAt: number } | null = null;

api.setTokenProvider(async (force) => {
  if (!force && cachedToken && Date.now() < cachedToken.expiresAt) return cachedToken.value;
  const requestId = ++tokenSeq;
  const token = await new Promise<string | null>((resolve) => {
    pendingTokens.set(requestId, resolve);
    post({ type: 'token-request', requestId, force });
    setTimeout(() => pendingTokens.has(requestId) && resolve(null), 15_000);
  });
  pendingTokens.delete(requestId);
  // Access tokens live 15 minutes; ask again well before.
  cachedToken = token ? { value: token, expiresAt: Date.now() + 5 * 60_000 } : null;
  return token;
});

const listeners = new Set<(message: NativeToEmbed) => void>();
window.__novioReceive = (message) => {
  if (message.type === 'token') pendingTokens.get(message.requestId)?.(message.token);
  listeners.forEach((l) => l(message));
};
window.addEventListener('message', (e) => {
  if (e.data && typeof e.data === 'object' && 'type' in e.data && e.source === window.parent)
    window.__novioReceive?.(e.data as NativeToEmbed);
});
window.addEventListener('error', (e) => post({ type: 'error', message: String(e.message) }));

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1, networkMode: 'always' } },
});

function useNativeMessage(handler: (message: NativeToEmbed) => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const l = (m: NativeToEmbed) => ref.current(m);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
}

/** Links to other pages (mentions, sub-pages) are opened by the native navigation. */
function NavigationBridge({ pageId }: { pageId: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const target = /\/p\/([^/?#]+)/.exec(location.pathname)?.[1];
    if (target && target !== pageId) {
      post({ type: 'open-page', pageId: target });
      void navigate(-1);
    }
  }, [location.pathname, pageId, navigate]);
  return null;
}

/** What the page shows under its title (text editor or whiteboard). */
export interface EmbedContentProps {
  init: EmbedInit;
  persistence: LocalDocPersistence;
  onStatus: (status: ConnectionStatus) => void;
  onContentChange: (hasContent: boolean) => void;
}

function EmbeddedPage({
  init,
  Content,
  fullHeight,
}: {
  init: EmbedInit;
  Content: ComponentType<EmbedContentProps>;
  fullHeight: boolean;
}) {
  const { t } = useTranslation();
  const { setPreference } = useTheme();
  const [online, setOnline] = useState(init.online);
  const [title, setTitle] = useState(init.title);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [hasContent, setHasContent] = useState<boolean | null>(null);
  const empty = hasContent === false && title.trim() === '';

  // Lets the app discard a new note left without title or content.
  useEffect(() => {
    if (hasContent !== null) post({ type: 'empty', pageId: init.pageId, empty });
  }, [empty, hasContent, init.pageId]);

  useEffect(() => setPreference(init.theme), [init.theme, setPreference]);
  useNativeMessage((m) => {
    if (m.type === 'theme') setPreference(m.theme);
    if (m.type === 'online') setOnline(m.online);
  });

  const persistence = useMemo<LocalDocPersistence>(
    () => ({
      load: async () => (init.state ? base64ToBytes(init.state) : null),
      save: (state) => post({ type: 'state', pageId: init.pageId, state: bytesToBase64(state) }),
    }),
    [init],
  );

  const onTitle = (value: string) => {
    setTitle(value);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      void api.pages
        .update(init.pageId, { title: value })
        .then(() => post({ type: 'title', pageId: init.pageId, title: value }))
        .catch(() => {});
    }, 600);
  };

  const titleInput = (
    <textarea
      aria-label={t('common.untitled')}
      placeholder={t('common.untitled')}
      value={title}
      rows={1}
      readOnly={init.readOnly || !online}
      onChange={(e) => onTitle(e.target.value)}
      className="mb-2 w-full resize-none bg-transparent text-3xl font-bold outline-none placeholder:text-muted-foreground/50"
    />
  );
  const content = (
    <Content
      init={init}
      persistence={persistence}
      onStatus={(status) => post({ type: 'status', status })}
      onContentChange={setHasContent}
    />
  );
  // Whiteboard: the drawing fills the screen under a smaller title.
  if (fullHeight)
    return (
      <div className="flex h-dvh flex-col">
        <div className="px-4 pt-4 [&_textarea]:mb-1 [&_textarea]:text-2xl">{titleInput}</div>
        <div className="min-h-0 flex-1 border-t">{content}</div>
      </div>
    );
  return (
    <div className="mx-auto max-w-3xl px-4 pb-24 pt-4">
      {titleInput}
      <div>{content}</div>
    </div>
  );
}

function App({
  Content,
  fullHeight,
}: {
  Content: ComponentType<EmbedContentProps>;
  fullHeight: boolean;
}) {
  const [init, setInit] = useState<EmbedInit | null>(null);
  useNativeMessage((m) => {
    if (m.type !== 'init') return;
    void i18n.changeLanguage(m.locale.startsWith('en') ? 'en' : 'fr');
    setInit(m);
  });
  useEffect(() => post({ type: 'ready' }), []);
  if (!init) return null;
  return (
    <MemoryRouter initialEntries={[`/w/${init.workspaceId}/p/${init.pageId}`]}>
      <StaticAuthProvider user={init.user}>
        <NavigationBridge pageId={init.pageId} />
        <EmbeddedPage key={init.pageId} init={init} Content={Content} fullHeight={fullHeight} />
      </StaticAuthProvider>
    </MemoryRouter>
  );
}

/** Starts the embedded page with its content (called by each entry point). */
export function renderEmbed(Content: ComponentType<EmbedContentProps>, fullHeight = false) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <App Content={Content} fullHeight={fullHeight} />
        </QueryClientProvider>
      </ThemeProvider>
    </StrictMode>,
  );
}
