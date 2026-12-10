import { HocuspocusProvider } from '@hocuspocus/provider';
import { pageDocumentName } from '@novio/shared';
import { useEffect, useRef, useState } from 'react';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { collabUrl, SYNCED_MARKER } from '@/lib/offline-docs';
import { LOCAL_DOC_PREFIX } from '@/lib/pwa';
import { setDocSyncState, type DocSyncState } from '@/lib/sync-status';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

/** Local copy of a page document, e.g. kept by the mobile app around the embedded editor. */
export interface LocalDocPersistence {
  load(): Promise<Uint8Array | null>;
  save(state: Uint8Array): void;
}

export interface PresenceUser {
  userId: string;
  name: string;
  color: string;
}

const CURSOR_COLORS = [
  '#e03e3e',
  '#d9730d',
  '#dfab01',
  '#0f7b6c',
  '#0b6e99',
  '#6940a5',
  '#ad1a72',
  '#64473a',
  '#2f8f46',
];
export const colorFor = (id: string) =>
  CURSOR_COLORS[
    [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % CURSOR_COLORS.length
  ]!;

export interface CollabSessionOptions {
  pageId: string;
  /** Whether the document has content (`onContentChange`). */
  hasContent: (doc: Y.Doc) => boolean;
  /** Whether a local copy is worth showing offline although never confirmed (default: hasContent). */
  hasLocalContent?: (doc: Y.Doc) => boolean;
  /** Where the local copy of the document lives (default: IndexedDB). */
  persistence?: LocalDocPersistence;
  onStatus?: (status: ConnectionStatus) => void;
  /** Called after each (re)authentication with whether the server granted read-only access. */
  onReadOnlyScope?: (readOnly: boolean) => void;
  /** Other people currently on the page (from Yjs awareness). */
  onPresence?: (people: PresenceUser[]) => void;
  /** Called on load and whenever the document goes from empty to non-empty or back. */
  onContentChange?: (hasContent: boolean) => void;
}

/**
 * Yjs document and WebSocket connection of one page (editor or whiteboard): local copy (offline),
 * re-authentication when access changes, sync state shown at the top of the page and presence.
 * `synced` once the server (or a local copy kept earlier) provided the document.
 */
export function useCollabSession(options: CollabSessionOptions) {
  const { pageId, persistence } = options;
  const { user } = useAuth();
  const [session, setSession] = useState<{ doc: Y.Doc; provider: HocuspocusProvider } | null>(null);
  const [synced, setSynced] = useState(false);
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    const doc = new Y.Doc();
    // Reports when the page gets (or loses) content, without waiting for the debounced saves.
    let hasContent: boolean | null = null;
    const checkContent = () => {
      const next = latest.current.hasContent(doc);
      if (next === hasContent) return;
      hasContent = next;
      latest.current.onContentChange?.(next);
    };
    if (latest.current.onContentChange) {
      doc.on('update', checkContent);
      checkContent();
    }
    // Local copy of the document: shown offline, edits made offline are merged on reconnection.
    // A copy that was synchronized once is usable offline, even when the page is still empty.
    let active = true;
    const showIfKept = (kept: boolean) => {
      const local = latest.current.hasLocalContent ?? latest.current.hasContent;
      if (active && (kept || local(doc))) setSynced(true);
    };
    const local = persistence
      ? externalPersistence(doc, persistence, showIfKept)
      : new IndexeddbPersistence(LOCAL_DOC_PREFIX + pageId, doc);
    if (local instanceof IndexeddbPersistence) {
      void local.whenSynced
        .then(() => local.get(SYNCED_MARKER))
        .then((kept) => showIfKept(kept === 1))
        .catch(() => showIfKept(false));
    }
    const provider = new HocuspocusProvider({
      url: collabUrl(),
      name: pageDocumentName(pageId),
      document: doc,
      token: async () => (await api.ensureAccessToken()) ?? '',
    });
    provider.on('synced', () => {
      if (!active) return;
      setSynced(true);
      if (local instanceof IndexeddbPersistence) void local.set(SYNCED_MARKER, 1).catch(() => {});
      else local.markSynced();
    });
    // Access changed on the server (page locked, sharing updated): re-authenticate this document
    // so the server applies the new read-only state.
    provider.on('close', ({ event }: { event: { reason?: string } }) => {
      if (event.reason !== 'Reset Connection') return;
      setTimeout(() => {
        // Re-authenticate on the same socket (detach() would send a close that the server may apply
        // to the new connection).
        void provider.sendToken().then(() => provider.startSync());
      }, 200);
    });
    provider.on('authenticated', ({ scope }: { scope: string }) =>
      latest.current.onReadOnlyScope?.(scope === 'readonly'),
    );
    // Sync state shown at the top of the page: socket status and edits not yet on the server.
    const syncKey = `${pageId}:${Math.random().toString(36).slice(2)}`;
    let syncState: DocSyncState = { status: 'connecting', unsynced: 0 };
    const reportSync = (patch: Partial<DocSyncState>) => {
      syncState = { ...syncState, ...patch };
      setDocSyncState(syncKey, syncState);
    };
    reportSync({});
    provider.on('status', ({ status }: { status: ConnectionStatus }) => {
      latest.current.onStatus?.(status);
      reportSync({ status });
    });
    provider.on('unsyncedChanges', ({ number }: { number: number }) =>
      reportSync({ unsynced: number }),
    );

    // Presence: publish who we are, report the other people on the page.
    const awareness = provider.awareness;
    if (awareness && user) {
      awareness.setLocalStateField('novio', {
        userId: user.id,
        name: user.name,
        color: colorFor(user.id),
      });
      const report = () => {
        const people = new Map<string, PresenceUser>();
        awareness.getStates().forEach((state, clientId) => {
          const p = (state as { novio?: PresenceUser }).novio;
          if (p && clientId !== awareness.clientID && p.userId !== user.id) people.set(p.userId, p);
        });
        latest.current.onPresence?.([...people.values()]);
      };
      awareness.on('change', report);
    }
    setSession({ doc, provider });
    return () => {
      active = false;
      setDocSyncState(syncKey, null);
      provider.destroy();
      void local.destroy();
      doc.destroy();
      setSession(null);
      setSynced(false);
    };
  }, [pageId]); // eslint-disable-line react-hooks/exhaustive-deps

  return { session, synced };
}

function externalPersistence(
  doc: Y.Doc,
  store: LocalDocPersistence,
  onLoaded: (kept: boolean) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(timer);
    timer = undefined;
    store.save(Y.encodeStateAsUpdate(doc));
  };
  const onUpdate = () => {
    timer ??= setTimeout(save, 1000);
  };
  void store.load().then((state) => {
    if (state) Y.applyUpdate(doc, state, 'local');
    doc.on('update', onUpdate);
    onLoaded(state !== null);
  });
  return {
    // Keeps a copy even when the server sent nothing new (empty page).
    markSynced: save,
    destroy: () => {
      doc.off('update', onUpdate);
      if (timer) save();
    },
  };
}
