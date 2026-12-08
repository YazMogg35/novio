import '@blocknote/core/fonts/inter.css';
import '@blocknote/mantine/style.css';
import './editor.css';
import { syntaxHighlighter } from '@blocknote/code-block';
import {
  filterSuggestionItems,
  insertOrUpdateBlockForSlashMenu,
  SuggestionMenu,
} from '@blocknote/core/extensions';
import { en, fr } from '@blocknote/core/locales';
import { CommentsExtension, DefaultThreadStoreAuth } from '@blocknote/core/comments';
import { withCollaboration, YjsThreadStore } from '@blocknote/core/yjs';
import { BlockNoteView } from '@blocknote/mantine';
import {
  BlockNoteViewEditor,
  FormattingToolbar,
  FormattingToolbarController,
  getDefaultReactSlashMenuItems,
  getFormattingToolbarItems,
  SuggestionMenuController,
  ThreadsSidebar,
  useComponentsContext,
  useCreateBlockNote,
  type DefaultReactSuggestionItem,
} from '@blocknote/react';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  normalizeLineEndings,
  PAGE_FRAGMENT,
  pageDocumentName,
  type Member,
  type PageSummary,
} from '@novio/shared';
import { FilePlus2, Link2, MessageSquareQuote, Sparkles, Table2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { usePageMutations, usePages } from '@/lib/queries';
import { useTheme } from '@/lib/theme';
import { useAiStatus } from '@/lib/ai';
import { assistant, type OutlineHeading } from '@/lib/assistant';
import { collabUrl, SYNCED_MARKER } from '@/lib/offline-docs';
import { setDocSyncState, type DocSyncState } from '@/lib/sync-status';
import { LOCAL_DOC_PREFIX, useOnline } from '@/lib/pwa';
import { AiPanel, type AiTarget } from './ai-panel';
import { hasDocumentContent } from './document-content';
import { fileUrlResolver, rememberFileUrl } from './file-urls';
import { PageLinkContext, schema, type NovioEditor } from './schema';
import { typographyExtension } from './typography';
import { toast } from 'sonner';

const CURSOR_COLORS = [
  '#e03e3e',
  '#d9730d',
  '#0f7b6c',
  '#0b6e99',
  '#6940a5',
  '#ad1a72',
  '#64473a',
  '#2f8f46',
];
const colorFor = (id: string) =>
  CURSOR_COLORS[
    [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % CURSOR_COLORS.length
  ]!;

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

interface Props {
  pageId: string;
  workspaceId: string;
  readOnly: boolean;
  onStatus?: (status: ConnectionStatus) => void;
  /** Called after each (re)authentication with whether the server granted read-only access. */
  onReadOnlyScope?: (readOnly: boolean) => void;
  /** Other people currently on the page (from Yjs awareness). */
  onPresence?: (people: PresenceUser[]) => void;
  /** Shows the comment threads panel next to the document. */
  showComments?: boolean;
  /** Where the local copy of the document lives (default: IndexedDB). */
  persistence?: LocalDocPersistence;
  /** Called on load and whenever the document goes from empty to non-empty or back. */
  onContentChange?: (hasContent: boolean) => void;
}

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

/** Owns the Yjs document and WebSocket connection of one page. */
export default function PageEditor({
  pageId,
  workspaceId,
  readOnly,
  onStatus,
  onReadOnlyScope,
  onPresence,
  showComments = false,
  persistence,
  onContentChange,
}: Props) {
  const { user } = useAuth();
  const [session, setSession] = useState<{ doc: Y.Doc; provider: HocuspocusProvider } | null>(null);
  const [synced, setSynced] = useState(false);
  const online = useOnline();
  const contentListener = useRef(onContentChange);
  contentListener.current = onContentChange;

  useEffect(() => {
    const doc = new Y.Doc();
    // Reports when the page gets (or loses) content, without waiting for the debounced saves.
    let hasContent: boolean | null = null;
    const checkContent = () => {
      const next = hasDocumentContent(doc.getXmlFragment(PAGE_FRAGMENT));
      if (next === hasContent) return;
      hasContent = next;
      contentListener.current?.(next);
    };
    if (onContentChange) {
      doc.on('update', checkContent);
      checkContent();
    }
    // Local copy of the document: shown offline, edits made offline are merged on reconnection.
    // A copy that was synchronized once is usable offline, even when the page is still empty.
    let active = true;
    const showIfKept = (kept: boolean) => {
      if (active && (kept || doc.getXmlFragment(PAGE_FRAGMENT).length > 0)) setSynced(true);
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
    const url = collabUrl();
    const provider = new HocuspocusProvider({
      url,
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
      onReadOnlyScope?.(scope === 'readonly'),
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
      onStatus?.(status);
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
        onPresence?.([...people.values()]);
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

  if (!session || !synced) return online ? <EditorSkeleton /> : <OfflineUnavailable />;
  return (
    <CollaborativeEditor
      doc={session.doc}
      provider={session.provider}
      pageId={pageId}
      workspaceId={workspaceId}
      readOnly={readOnly}
      showComments={showComments}
    />
  );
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

function OfflineUnavailable() {
  const { t } = useTranslation();
  return <p className="py-2 text-sm text-muted-foreground">{t('offline.pageUnavailable')}</p>;
}

function EditorSkeleton() {
  return (
    <div className="space-y-3 py-2" aria-busy="true">
      <div className="h-4 w-3/4 animate-pulse rounded bg-muted" />
      <div className="h-4 w-1/2 animate-pulse rounded bg-muted" />
      <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
    </div>
  );
}

const highlighter: typeof syntaxHighlighter | null = syntaxHighlighter;

/** BlockNote's dictionary, with our placeholder and a fix of its French "retait" typo. */
function dictionaryFor(language: string, placeholder: string) {
  const base = language === 'en' ? en : fr;
  return {
    ...base,
    placeholders: { ...base.placeholders, default: placeholder },
    formatting_toolbar:
      language === 'en'
        ? base.formatting_toolbar
        : {
            ...base.formatting_toolbar,
            unnest: { ...base.formatting_toolbar.unnest, tooltip: 'Diminuer le retrait du bloc' },
          },
  };
}

const resolveFileUrl = fileUrlResolver((id) => api.files.get(id));

function CollaborativeEditor({
  doc,
  provider,
  pageId,
  workspaceId,
  readOnly,
  showComments,
}: {
  doc: Y.Doc;
  provider: HocuspocusProvider;
  pageId: string;
  workspaceId: string;
  readOnly: boolean;
  showComments: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { resolved } = useTheme();
  const navigate = useNavigate();
  const pages = usePages(workspaceId);
  const queryClient = useQueryClient();
  const membersQuery = {
    queryKey: ['members', workspaceId],
    queryFn: () => api.workspaces.members(workspaceId),
    staleTime: 10_000,
  };
  useQuery(membersQuery);
  const { create } = usePageMutations(workspaceId);

  const editor = useCreateBlockNote(
    withCollaboration({
      schema,
      dictionary: dictionaryFor(i18n.language, t('editor.placeholder')),
      extensions: [
        // Absent from the mobile embed build (the grammars would weigh several megabytes).
        ...(highlighter ? [highlighter] : []),
        typographyExtension,
        // Comment threads live in the page's Yjs document ("threads" map): synced and persisted
        // with it. Read-only connections can view them but the server ignores their writes.
        CommentsExtension({
          threadStore: new YjsThreadStore(
            user?.id ?? 'anonymous',
            doc.getMap('threads'),
            new DefaultThreadStoreAuth(user?.id ?? 'anonymous', readOnly ? 'comment' : 'editor'),
          ),
          resolveUsers: async (ids) => {
            const members = await queryClient.fetchQuery(membersQuery).catch(() => [] as Member[]);
            return ids.map((id) => {
              const m = members.find((x) => x.userId === id);
              return { id, username: m?.name ?? t('common.formerMember'), avatarUrl: '' };
            });
          },
        }),
      ],
      uploadFile: async (file: File) => {
        const uploaded = await api.files.upload(workspaceId, file, file.name, pageId);
        rememberFileUrl(uploaded.id, uploaded.url);
        return `/api/files/${uploaded.id}`;
      },
      // An image copied from a web page puts both the file and an HTML <img> pointing to the site
      // in the clipboard: the editor would keep the HTML (external image, blocked by the security
      // policy, or only its text). The file is stored instead. Word / Excel content (real text,
      // with a picture of it as a file) is pasted as before.
      pasteHandler: ({ event, editor, defaultPasteHandler }) => {
        const images = [...(event.clipboardData?.files ?? [])].filter((f) =>
          f.type.startsWith('image/'),
        );
        if (
          images.length === 0 ||
          !isCopiedImage(event.clipboardData?.getData('text/html') ?? '')
        ) {
          normalizeMarkdownPaste(editor);
          return defaultPasteHandler();
        }
        void pasteImages(editor, images, async (file) => {
          const uploaded = await api.files.upload(workspaceId, file, file.name, pageId);
          rememberFileUrl(uploaded.id, uploaded.url);
          return `/api/files/${uploaded.id}`;
        }).catch((err: unknown) => toast.error(errorMessage(err)));
        return true;
      },
      resolveFileUrl,
      collaboration: {
        fragment: doc.getXmlFragment(PAGE_FRAGMENT),
        provider: { awareness: provider.awareness ?? undefined },
        user: { name: user?.name ?? t('common.anonymous'), color: colorFor(user?.id ?? 'x') },
        showCursorLabels: 'activity',
      },
    }),
    [doc, provider],
  );

  // Spell checking (Settings › Editor), on by default.
  const spellcheck = user?.preferences.editor?.spellcheck ?? true;
  useEffect(() => {
    editor.domElement?.setAttribute('spellcheck', String(spellcheck));
  }, [editor, spellcheck]);

  // Headings of the document for the outline of the assistant panel.
  useEffect(() => {
    const publish = () => {
      const headings: OutlineHeading[] = [];
      const walk = (blocks: typeof editor.document) => {
        for (const b of blocks) {
          if (b.type === 'heading') {
            const text = (Array.isArray(b.content) ? b.content : [])
              .map((c) => ('text' in c ? c.text : ''))
              .join('');
            headings.push({ id: b.id, level: Number(b.props.level) || 1, text });
          }
          if (b.children.length) walk(b.children);
        }
      };
      walk(editor.document);
      assistant.setHeadings(pageId, headings);
    };
    publish();
    const unsubscribe = editor.onChange(publish);
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [editor, pageId]);

  const aiStatus = useAiStatus();
  const canAi = Boolean(aiStatus.data?.write) && !readOnly;
  const [aiTarget, setAiTarget] = useState<AiTarget | null>(null);

  /** Opens the AI panel on the selection, or on the block at the cursor. */
  const openAi = useCallback(
    (mode: AiTarget['mode']) => {
      const selection = editor.getSelection();
      const blocks =
        mode === 'selection' && selection?.blocks.length
          ? selection.blocks
          : [editor.getTextCursorPosition().block];
      const last = blocks.at(-1)!;
      const element = editor.domElement?.querySelector(`[data-id="${last.id}"]`);
      const rect = element?.getBoundingClientRect() ?? editor.domElement?.getBoundingClientRect();
      const { from, to } = editor._tiptapEditor.state.selection;
      setAiTarget({
        mode,
        blocks,
        selectedText: mode === 'selection' ? editor.getSelectedText() : '',
        range:
          mode === 'selection' && from !== to
            ? { from, to, text: editor._tiptapEditor.state.doc.textBetween(from, to, '\n') }
            : undefined,
        top: (rect?.bottom ?? 120) + 8,
        left: rect?.left ?? 120,
      });
    },
    [editor],
  );

  // Space on an empty line opens the AI panel (like Notion AI).
  useEffect(() => {
    const root = editor.domElement;
    if (!canAi || !root) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== ' ' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const block = editor.getTextCursorPosition().block;
      if (
        block.type === 'paragraph' &&
        Array.isArray(block.content) &&
        block.content.length === 0
      ) {
        e.preventDefault();
        openAi('cursor');
      }
    };
    root.addEventListener('keydown', onKeyDown, true);
    return () => root.removeEventListener('keydown', onKeyDown, true);
  }, [editor, canAi, openAi]);

  // Stable component: a new function on each render would remount the toolbar (and lose clicks
  // such as "add comment").
  const aiLabel = t('ai.button');
  const formattingToolbar = useCallback(
    () => (
      <FormattingToolbar>
        {canAi && <AiToolbarButton onClick={() => openAi('selection')} label={aiLabel} />}
        {getFormattingToolbarItems()}
      </FormattingToolbar>
    ),
    [canAi, openAi, aiLabel],
  );

  const linkContext = useMemo(() => {
    const map = new Map((pages.data ?? []).map((p) => [p.id, p]));
    return {
      pageInfo: (id: string) => map.get(id),
      hrefFor: (id: string) => (map.has(id) ? `/w/${workspaceId}/p/${id}` : null),
    };
  }, [pages.data, workspaceId]);

  const insertMention = (ed: NovioEditor, page: Pick<PageSummary, 'id' | 'title'>) =>
    ed.insertInlineContent([
      { type: 'pageMention', props: { pageId: page.id, title: page.title } },
      ' ',
    ]);

  const slashItems = (ed: NovioEditor): DefaultReactSuggestionItem[] => [
    ...(canAi
      ? [
          {
            title: t('ai.slash'),
            subtext: t('ai.slashHint'),
            aliases: ['ia', 'ai', 'assistant', 'rediger', 'claude', 'gpt'],
            group: t('ai.button'),
            icon: <Sparkles size={18} />,
            onItemClick: () => openAi('cursor'),
          },
        ]
      : []),
    ...getDefaultReactSlashMenuItems(ed),
    {
      title: t('editor.callout'),
      subtext: t('editor.calloutHint'),
      aliases: ['callout', 'encadre', 'note', 'info'],
      group: t('editor.groupBasic'),
      icon: <MessageSquareQuote size={18} />,
      onItemClick: () => insertOrUpdateBlockForSlashMenu(ed, { type: 'callout' }),
    },
    {
      title: t('editor.pageLink'),
      subtext: t('editor.pageLinkHint'),
      aliases: ['lien', 'page', 'link', 'mention'],
      group: t('editor.groupPages'),
      icon: <Link2 size={18} />,
      onItemClick: () => ed.getExtension(SuggestionMenu)?.openSuggestionMenu('@'),
    },
    {
      title: t('editor.subpage'),
      subtext: t('editor.subpageHint'),
      aliases: ['sous-page', 'subpage', 'page'],
      group: t('editor.groupPages'),
      icon: <FilePlus2 size={18} />,
      onItemClick: async () => {
        const child = await create.mutateAsync({ parentId: pageId });
        insertMention(ed, child);
        void navigate(`/w/${workspaceId}/p/${child.id}`);
      },
    },
    {
      title: t('database.slash'),
      subtext: t('database.slashHint'),
      aliases: ['base', 'database', 'tableau', 'table', 'kanban', 'calendrier', 'bdd'],
      group: t('editor.groupPages'),
      icon: <Table2 size={18} />,
      onItemClick: async () => {
        const child = await create.mutateAsync({ parentId: pageId, kind: 'database' });
        insertMention(ed, child);
        void navigate(`/w/${workspaceId}/p/${child.id}`);
      },
    },
  ];

  // Synchronous so that Enter always picks the visible item; the member list is refreshed in the
  // background when the menu opens (people who just joined appear after a few keystrokes).
  const mentionItems = (ed: NovioEditor, query: string): DefaultReactSuggestionItem[] => {
    const q = query.toLowerCase();
    // Right after typing @, refresh the member list (someone may have just joined).
    if (query === '') void queryClient.invalidateQueries({ queryKey: membersQuery.queryKey });
    const members = queryClient.getQueryData<Member[]>(membersQuery.queryKey) ?? [];
    const people = members
      .filter((m) => m.userId !== user?.id && `${m.name} ${m.email}`.toLowerCase().includes(q))
      .slice(0, 6)
      .map((m) => ({
        title: m.name,
        subtext: m.email,
        icon: <span className="novio-avatar">{m.name.charAt(0).toUpperCase()}</span>,
        group: t('editor.groupPeople'),
        onItemClick: () =>
          ed.insertInlineContent([
            { type: 'userMention', props: { userId: m.userId, name: m.name } },
            ' ',
          ]),
      }));
    const pageItems = (pages.data ?? [])
      .filter((p) => p.id !== pageId && (p.title || t('common.untitled')).toLowerCase().includes(q))
      .slice(0, 10)
      .map((p) => ({
        title: p.title || t('common.untitled'),
        icon: <span>{p.icon ?? '📄'}</span>,
        group: t('editor.groupPages'),
        onItemClick: () => insertMention(ed, p),
      }));
    return [...people, ...pageItems];
  };

  return (
    <PageLinkContext value={linkContext}>
      <BlockNoteView
        editor={editor}
        theme={resolved}
        editable={!readOnly}
        slashMenu={false}
        formattingToolbar={false}
        renderEditor={false}
        className="novio-editor"
        data-font={user?.preferences.editor?.font ?? 'sans'}
        data-testid="page-editor"
      >
        <div className="flex items-start gap-6">
          <div className="min-w-0 flex-1">
            <BlockNoteViewEditor />
          </div>
          {showComments && (
            <aside
              className="novio-comments sticky top-4 hidden w-72 shrink-0 lg:block print:hidden"
              aria-label={t('comments.title')}
            >
              <h2 className="mb-2 text-sm font-semibold">{t('comments.title')}</h2>
              <ThreadsSidebar filter="open" sort="position" />
            </aside>
          )}
        </div>
        <FormattingToolbarController formattingToolbar={formattingToolbar} />
        <SuggestionMenuController
          triggerCharacter="/"
          getItems={async (query) => filterSuggestionItems(slashItems(editor), query)}
        />
        <SuggestionMenuController
          triggerCharacter="@"
          getItems={async (query) => mentionItems(editor, query)}
        />
      </BlockNoteView>
      {aiTarget && (
        <AiPanel
          editor={editor}
          target={aiTarget}
          workspaceId={workspaceId}
          pageId={pageId}
          onClose={() => setAiTarget(null)}
        />
      )}
    </PageLinkContext>
  );
}

function AiToolbarButton({ onClick, label }: { onClick: () => void; label: string }) {
  const Components = useComponentsContext()!;
  return (
    <Components.FormattingToolbar.Button
      className="novio-ai-button"
      mainTooltip={label}
      label={label}
      icon={<Sparkles size={16} />}
      onClick={onClick}
    >
      <span className="flex items-center gap-1 font-medium text-primary">
        <Sparkles size={15} /> {label}
      </span>
    </Components.FormattingToolbar.Button>
  );
}

/** HTML of a copied image: one or more <img> and no text of its own (besides alt / title). */
function isCopiedImage(html: string): boolean {
  if (!html.trim()) return true;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return doc.querySelector('img') !== null && (doc.body.textContent ?? '').trim().length === 0;
}

const crlfSafeEditors = new WeakSet<object>();

/** Markdown copied on Windows (CRLF line endings) keeps its code blocks and lists once pasted. */
function normalizeMarkdownPaste(editor: Pick<NovioEditor, 'pasteMarkdown'>) {
  if (crlfSafeEditors.has(editor)) return;
  const pasteMarkdown = editor.pasteMarkdown.bind(editor);
  editor.pasteMarkdown = (markdown: string) => pasteMarkdown(normalizeLineEndings(markdown));
  crlfSafeEditors.add(editor);
}

/** Stores pasted image files and inserts them as image blocks at the cursor. */
async function pasteImages(
  editor: NovioEditor,
  files: File[],
  upload: (file: File) => Promise<string>,
) {
  const current = editor.getTextCursorPosition().block;
  const empty = Array.isArray(current.content) && current.content.length === 0;
  const blocks = [];
  for (const file of files) {
    const name = file.name && file.name !== 'image.png' ? file.name : `image-${Date.now()}.png`;
    blocks.push({ type: 'image' as const, props: { url: await upload(file), name } });
  }
  if (empty && current.type === 'paragraph') editor.replaceBlocks([current], blocks as never);
  else editor.insertBlocks(blocks as never, current, 'after');
}
