import '@excalidraw/excalidraw/index.css';
import './whiteboard.css';
import {
  CaptureUpdateAction,
  Excalidraw,
  MainMenu,
  reconcileElements,
  restoreElements,
} from '@excalidraw/excalidraw';
import type { OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type {
  BinaryFileData,
  BinaryFiles,
  Collaborator,
  ExcalidrawImperativeAPI,
  SocketId,
} from '@excalidraw/excalidraw/types';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import {
  WHITEBOARD_ELEMENTS,
  WHITEBOARD_FILES,
  isEmbeddedContent,
  type WhiteboardFile,
} from '@novio/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import type * as Y from 'yjs';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  colorFor,
  useCollabSession,
  type ConnectionStatus,
  type LocalDocPersistence,
  type PresenceUser,
} from '@/lib/collab-session';
import { dataUrlBlob } from '@/lib/data-url';
import { useOnline } from '@/lib/pwa';
import { useTheme } from '@/lib/theme';
import { fileUrlResolver, rememberFileUrl } from '../editor/file-urls';

/** Changes made here: not applied back to the scene when the document reports them. */
const LOCAL = Symbol('whiteboard-local');
/** Local edits are sent at most this often (a drag changes the element on every frame). */
const SEND_INTERVAL_MS = 80;
const POINTER_INTERVAL_MS = 50;

type Element = OrderedExcalidrawElement;

interface Props {
  pageId: string;
  workspaceId: string;
  readOnly: boolean;
  onStatus?: (status: ConnectionStatus) => void;
  onReadOnlyScope?: (readOnly: boolean) => void;
  onPresence?: (people: PresenceUser[]) => void;
  /** Whether the board has drawings (the mobile app discards a new board left empty). */
  onContentChange?: (hasContent: boolean) => void;
  persistence?: LocalDocPersistence;
}

const hasDrawings = (doc: Y.Doc) =>
  [...doc.getMap<{ isDeleted?: boolean }>(WHITEBOARD_ELEMENTS).values()].some((e) => !e.isDeleted);

/** Whiteboard page (Excalidraw) on the page's collaborative document. */
export default function Whiteboard(props: Props) {
  const { pageId, persistence, onStatus, onReadOnlyScope, onPresence, onContentChange } = props;
  const online = useOnline();
  const { t } = useTranslation();
  const { user } = useAuth();
  const { session, synced } = useCollabSession({
    pageId,
    persistence,
    hasContent: hasDrawings,
    onStatus,
    onContentChange,
    onReadOnlyScope,
    onPresence,
  });
  if (!session || !synced)
    return online ? (
      <div className="h-full animate-pulse rounded-lg bg-muted/40" aria-busy="true" />
    ) : (
      <p className="p-4 text-sm text-muted-foreground">{t('offline.pageUnavailable')}</p>
    );
  return (
    <Board
      key={pageId}
      doc={session.doc}
      provider={session.provider}
      workspaceId={props.workspaceId}
      pageId={pageId}
      readOnly={props.readOnly}
      resolveFileUrl={resolveFileUrl}
      user={user ? { id: user.id, name: user.name } : null}
    />
  );
}

const resolveFileUrl = fileUrlResolver((id) => api.files.get(id));

/** Shared by the page and the public page: the scene, kept in sync with the Yjs document. */
export function Board({
  doc,
  provider,
  workspaceId,
  pageId,
  readOnly,
  resolveFileUrl: resolve,
  user,
}: {
  doc: Y.Doc;
  provider: HocuspocusProvider | null;
  workspaceId: string | null;
  pageId: string;
  readOnly: boolean;
  resolveFileUrl: (url: string) => Promise<string>;
  /** Person drawing (pointer shown to the others); null on a public page. */
  user: { id: string; name: string } | null;
}) {
  const { i18n, t } = useTranslation();
  const { resolved } = useTheme();
  const [excalidraw, setExcalidraw] = useState<ExcalidrawImperativeAPI | null>(null);
  const elements = useMemo(() => doc.getMap<Element>(WHITEBOARD_ELEMENTS), [doc]);
  const files = useMemo(() => doc.getMap<WhiteboardFile>(WHITEBOARD_FILES), [doc]);
  /** Version of each element as last sent or received: unchanged elements are not sent again. */
  const known = useRef(new Map<string, number>());
  const initialData = useMemo(() => {
    // Web pages and free HTML embedded in a drawing are never shown (see isEmbeddedContent).
    const stored = [...elements.values()].filter((e) => !isEmbeddedContent(e));
    for (const element of stored) known.current.set(element.id, element.version);
    return {
      elements: restoreElements(stored, null),
      scrollToContent: true,
    };
  }, [elements]);

  // Images: shown once loaded from Novio (as data URLs, as Excalidraw needs them).
  const loading = useRef(new Set<string>());
  useEffect(() => {
    if (!excalidraw) return;
    const load = () => {
      const present = excalidraw.getFiles();
      files.forEach((file, id) => {
        if (present[id] || loading.current.has(id)) return;
        loading.current.add(id);
        void resolve(file.url)
          .then((url) => fetch(url))
          .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
          .then(blobToDataUrl)
          .then((dataURL) =>
            excalidraw.addFiles([
              {
                id,
                mimeType: file.mimeType,
                dataURL,
                created: file.created,
              } as BinaryFileData,
            ]),
          )
          .catch(() => {
            /* offline and never seen here: shown once reachable */
          })
          .finally(() => loading.current.delete(id));
      });
    };
    load();
    files.observe(load);
    window.addEventListener('online', load);
    return () => {
      files.unobserve(load);
      window.removeEventListener('online', load);
    };
  }, [excalidraw, files, resolve]);

  // Changes of the other people (and of a restored version): merged into the scene.
  useEffect(() => {
    if (!excalidraw) return;
    const onRemote = (event: Y.YMapEvent<Element>, tx: Y.Transaction) => {
      if (tx.origin === LOCAL) return;
      const removed = new Set<string>();
      const remote: Element[] = [];
      event.changes.keys.forEach((change, id) => {
        if (change.action === 'delete') removed.add(id);
        else {
          const element = elements.get(id);
          if (element && !isEmbeddedContent(element)) remote.push(element);
        }
      });
      for (const element of remote) known.current.set(element.id, element.version);
      const local = excalidraw.getSceneElementsIncludingDeleted().filter((e) => !removed.has(e.id));
      excalidraw.updateScene({
        elements: reconcileElements(
          local,
          restoreElements(remote, null) as never,
          excalidraw.getAppState(),
        ),
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    };
    elements.observe(onRemote);
    return () => elements.unobserve(onRemote);
  }, [excalidraw, elements]);

  // Local changes: the elements whose version changed, sent in small batches.
  const pending = useRef(new Map<string, Element>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = () => {
    timer.current = undefined;
    if (pending.current.size === 0) return;
    const batch = [...pending.current.values()];
    pending.current.clear();
    doc.transact(() => {
      for (const element of batch) {
        const stored = elements.get(element.id);
        if (
          !stored ||
          stored.version < element.version ||
          (stored.version === element.version && stored.versionNonce !== element.versionNonce)
        )
          // A copy: Excalidraw mutates its elements in place, and the document keeps the object it
          // is given (the next change would otherwise look already stored, and never be sent).
          elements.set(element.id, structuredClone(element));
      }
    }, LOCAL);
  };
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Pasted or dropped images: stored in Novio, the document keeps their stable address.
  const uploading = useRef(new Set<string>());
  const upload = (stored: BinaryFiles) => {
    if (!workspaceId) return;
    for (const file of Object.values(stored)) {
      if (files.has(file.id) || uploading.current.has(file.id)) continue;
      uploading.current.add(file.id);
      const extension = file.mimeType.split('/')[1]?.replace('svg+xml', 'svg') ?? 'png';
      // Decoded here: fetch() of a data: address is refused by the security policy.
      void Promise.resolve()
        .then(() => dataUrlBlob(file.dataURL))
        .then((blob) => api.files.upload(workspaceId, blob, `dessin.${extension}`, pageId))
        .then((uploaded) => {
          rememberFileUrl(uploaded.id, uploaded.url);
          files.set(file.id, {
            mimeType: file.mimeType,
            url: `/api/files/${uploaded.id}`,
            created: file.created,
          });
        })
        .catch((err: unknown) => {
          // Offline: tried again with the next change once the connection is back.
          if (navigator.onLine) toast.error(errorMessage(err));
        })
        .finally(() => uploading.current.delete(file.id));
    }
  };

  // Presence: pointers of the other people on the board (own pointer sent at most 20 times/s).
  const awareness = provider?.awareness ?? null;
  const lastPointer = useRef<{ pointer: Collaborator['pointer']; button: 'up' | 'down' } | null>(
    null,
  );
  const pointerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (!excalidraw || !awareness) return;
    const report = () => {
      const collaborators = new Map<SocketId, Collaborator>();
      awareness.getStates().forEach((state, clientId) => {
        if (clientId === awareness.clientID) return;
        const person = (state as { novio?: PresenceUser }).novio;
        const pointer = (state as { pointer?: Collaborator['pointer'] }).pointer;
        if (!person) return;
        collaborators.set(String(clientId) as SocketId, {
          id: person.userId,
          username: person.name,
          pointer,
          button: (state as { button?: 'up' | 'down' }).button,
          color: { background: person.color, stroke: person.color },
        });
      });
      excalidraw.updateScene({ collaborators, captureUpdate: CaptureUpdateAction.NEVER });
    };
    awareness.on('change', report);
    report();
    return () => awareness.off('change', report);
  }, [excalidraw, awareness]);

  return (
    <div className="novio-whiteboard h-full w-full" data-testid="whiteboard">
      <Excalidraw
        excalidrawAPI={setExcalidraw}
        initialData={initialData}
        theme={resolved === 'dark' ? 'dark' : 'light'}
        langCode={i18n.language.startsWith('en') ? 'en' : 'fr-FR'}
        viewModeEnabled={readOnly}
        // No embedded web content, nor the AI tools that generate some (see isEmbeddedContent).
        validateEmbeddable={false}
        aiEnabled={false}
        isCollaborating={Boolean(provider)}
        name={t('whiteboard.title')}
        UIOptions={{
          canvasActions: {
            loadScene: false,
            saveToActiveFile: false,
            toggleTheme: false,
            export: { saveFileToDisk: true },
          },
        }}
        onChange={(scene, _appState, stored) => {
          if (readOnly) return;
          for (const element of scene) {
            if (isEmbeddedContent(element)) continue;
            if (known.current.get(element.id) === element.version) continue;
            known.current.set(element.id, element.version);
            pending.current.set(element.id, element);
          }
          if (pending.current.size > 0) timer.current ??= setTimeout(flush, SEND_INTERVAL_MS);
          upload(stored);
        }}
        onPointerUpdate={({ pointer, button }) => {
          if (!awareness || !user) return;
          lastPointer.current = { pointer, button };
          pointerTimer.current ??= setTimeout(() => {
            pointerTimer.current = undefined;
            const latest = lastPointer.current;
            if (!latest) return;
            if (!awareness.getLocalState()?.novio)
              awareness.setLocalStateField('novio', {
                userId: user.id,
                name: user.name,
                color: colorFor(user.id),
              });
            awareness.setLocalStateField('pointer', latest.pointer);
            awareness.setLocalStateField('button', latest.button);
          }, POINTER_INTERVAL_MS);
        }}
      >
        <MainMenu>
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.Help />
          {!readOnly && <MainMenu.DefaultItems.ClearCanvas />}
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
    </div>
  );
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('read'));
    reader.readAsDataURL(blob);
  });
}
