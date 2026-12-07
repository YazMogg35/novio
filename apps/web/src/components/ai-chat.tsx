import type { AiChatMessage, AiConversation, AiSource, AiStreamEvent } from '@novio/shared';
import { ArrowUp, CornerDownLeft, MessageSquarePlus, Sparkles, Square } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Answer } from './ai-answer';
import { PageIcon } from './page-icon';

interface Message extends AiChatMessage {
  sources?: AiSource[];
  error?: string;
}

// --- Conversations (kept while the app is open: leaving the page does not lose them) ------------

interface Conversation {
  /** Saved conversation on the server (full page only), once created. */
  id: string | null;
  messages: Message[];
  streaming: boolean;
  controller: AbortController | null;
}

const EMPTY: Conversation = { id: null, messages: [], streaming: false, controller: null };
const conversations = new Map<string, Conversation>();
const listeners = new Set<() => void>();

function update(key: string, fn: (c: Conversation) => Conversation) {
  conversations.set(key, fn(conversations.get(key) ?? EMPTY));
  listeners.forEach((l) => l());
}

/** Key of the conversation shown on the "Demander à mes notes" page of a workspace. */
export const askConversationKey = (workspaceId: string) => `page:${workspaceId}`;

export const getConversationId = (key: string) => conversations.get(key)?.id ?? null;

/** Shows a saved conversation (read from the server), or a new one when `saved` is null. */
export function showConversation(key: string, saved: AiConversation | null) {
  conversations.get(key)?.controller?.abort();
  update(key, () =>
    saved
      ? {
          ...EMPTY,
          id: saved.id,
          messages: saved.messages.map((m) => ({
            role: m.role,
            content: m.content,
            sources: m.sources,
            error: m.error ?? undefined,
          })),
        }
      : EMPTY,
  );
}

function useConversation(key: string): Conversation {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => conversations.get(key) ?? EMPTY,
    () => conversations.get(key) ?? EMPTY,
  );
}

/**
 * Conversation with the AI about the notes: in the right-hand panel (with the open page as
 * context) or as a full page ("Demander à mes notes").
 */
export function AiChat({
  workspaceId,
  page,
  canSearchNotes,
  variant,
  openPage,
  header,
  onConversation,
  loading = false,
}: {
  workspaceId: string;
  /** Page shown next to the panel, offered as context. */
  page: { id: string; title: string } | null;
  canSearchNotes: boolean;
  variant: 'panel' | 'page';
  /** Opens a cited page (default: link in the current tab). */
  openPage?: (pageId: string) => void;
  /** Full page: actions shown above the conversation (history, new conversation). */
  header?: ReactNode;
  /** Full page: a saved conversation was created by the first question. */
  onConversation?: (id: string) => void;
  /** Full page: a saved conversation is being read. */
  loading?: boolean;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  // The full page saves its conversations on the server; the side panel keeps them in memory.
  const save = variant === 'page';
  const key = save ? askConversationKey(workspaceId) : `panel:${workspaceId}`;
  const { id: conversationId, messages, streaming, controller } = useConversation(key);
  const [question, setQuestion] = useState('');
  const [usePage, setUsePage] = useState(true);
  const bottom = useRef<HTMLDivElement>(null);
  const withPage = usePage && page !== null;
  const canSend = question.trim().length >= 2 && (withPage || canSearchNotes);
  const empty = messages.length === 0;

  useEffect(() => {
    // (no return value: scrollIntoView returns a promise in recent browsers)
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  const patchLast = (fn: (m: Message) => Message) =>
    update(key, (c) => ({ ...c, messages: [...c.messages.slice(0, -1), fn(c.messages.at(-1)!)] }));

  const send = async () => {
    if (!canSend || streaming) return;
    const text = question.trim();
    const history = messages
      .filter((m) => !m.error)
      .map(({ role, content }) => ({ role, content }));
    setQuestion('');
    const abort = new AbortController();
    update(key, (c) => ({
      ...c,
      streaming: true,
      controller: abort,
      messages: [
        ...c.messages,
        { role: 'user', content: text },
        { role: 'assistant', content: '' },
      ],
    }));
    try {
      await api.ai.ask(
        workspaceId,
        text,
        (event: AiStreamEvent) => {
          if (event.type === 'conversation') {
            update(key, (c) => ({ ...c, id: event.id }));
            onConversation?.(event.id);
          } else if (event.type === 'sources') patchLast((m) => ({ ...m, sources: event.sources }));
          else if (event.type === 'delta')
            patchLast((m) => ({ ...m, content: m.content + event.text }));
          else if (event.type === 'error') patchLast((m) => ({ ...m, error: event.message }));
        },
        abort.signal,
        save
          ? { save: true, ...(conversationId ? { conversationId } : {}) }
          : { history, ...(withPage ? { pageId: page.id } : {}) },
      );
    } catch (err) {
      if (!abort.signal.aborted) patchLast((m) => ({ ...m, error: errorMessage(err) }));
    } finally {
      update(key, (c) => ({ ...c, streaming: false, controller: null }));
      // The history lists the most recent conversations first.
      if (save) void qc.invalidateQueries({ queryKey: ['ai-conversations', workspaceId] });
    }
  };
  const reset = () => update(key, () => EMPTY);
  const pageLink = (pageId: string) => ({
    to: `/w/${workspaceId}/p/${pageId}`,
    onClick: openPage
      ? (e: MouseEvent) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          openPage(pageId);
        }
      : undefined,
  });

  const thread = messages.map((m, i) =>
    m.role === 'user' ? (
      <div
        key={i}
        className={cn(
          'rounded-lg bg-muted px-3 py-2 text-sm',
          variant === 'page' ? 'ml-auto max-w-[80%] whitespace-pre-wrap' : 'ml-8',
        )}
      >
        {m.content}
      </div>
    ) : (
      <div key={i} className="space-y-2">
        {m.content ? (
          <Answer
            text={m.content}
            sources={m.sources ?? []}
            workspaceId={workspaceId}
            onNavigate={() => {}}
            openPage={openPage}
          />
        ) : (
          !m.error && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Sparkles className="size-4 animate-pulse text-primary" /> {t('ai.thinking')}
            </p>
          )
        )}
        {m.error && (
          <p role="alert" className="text-sm text-destructive">
            {m.error}
          </p>
        )}
        {m.sources && m.sources.length > 0 && (
          <ol className="space-y-0.5 border-t pt-2" aria-label={t('ai.ask.sources')}>
            {m.sources.map((s) => (
              <li key={s.n}>
                <Link
                  {...pageLink(s.pageId)}
                  className="flex items-center gap-2 rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-muted"
                >
                  <span className="w-4">{s.n}.</span>
                  <PageIcon icon={s.icon} className="size-3.5" />
                  <span className="truncate">{s.title || t('common.untitled')}</span>
                </Link>
              </li>
            ))}
          </ol>
        )}
      </div>
    ),
  );

  const input = (
    <textarea
      value={question}
      onChange={(e) => setQuestion(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          void send();
        }
      }}
      rows={2}
      autoFocus={variant === 'page'}
      placeholder={t('ai.ask.placeholder')}
      aria-label={t('ai.ask.placeholder')}
      className={cn(
        'w-full resize-none bg-background text-sm outline-none',
        variant === 'panel'
          ? 'rounded-md border px-3 py-2 focus-visible:ring-2 focus-visible:ring-ring'
          : 'px-1 py-1',
      )}
    />
  );
  const sendButton = streaming ? (
    <Button type="button" size="sm" variant="secondary" onClick={() => controller?.abort()}>
      <Square /> {t('ai.stop')}
    </Button>
  ) : (
    <Button
      type="submit"
      size="icon"
      disabled={!canSend}
      aria-label={t('ai.send')}
      className={variant === 'page' ? 'rounded-full' : undefined}
    >
      {variant === 'page' ? <ArrowUp /> : <CornerDownLeft />}
    </Button>
  );
  const newChat = !empty && !streaming && (
    <Button
      type="button"
      variant="ghost"
      size={variant === 'page' ? 'sm' : 'icon'}
      onClick={reset}
      aria-label={t('assistant.newChat')}
      title={t('assistant.newChat')}
    >
      <MessageSquarePlus />
      {variant === 'page' && t('assistant.newChat')}
    </Button>
  );
  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void send();
  };

  if (variant === 'page') {
    const composer = (
      <form
        onSubmit={onSubmit}
        className="rounded-xl border bg-background p-3 shadow-sm focus-within:ring-2 focus-within:ring-ring"
      >
        {input}
        <div className="mt-1 flex items-center justify-end gap-2">{sendButton}</div>
      </form>
    );
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-4">
          {header}
        </div>
        <div
          className="min-h-0 flex-1 overflow-y-auto"
          aria-live="polite"
          data-testid="assistant-messages"
        >
          {loading ? (
            <p className="flex items-center justify-center gap-2 pt-24 text-sm text-muted-foreground">
              <Sparkles className="size-4 animate-pulse text-primary" /> {t('common.loading')}
            </p>
          ) : empty ? (
            <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center gap-6 px-6 py-12">
              <div className="flex flex-col items-center gap-3 text-center">
                <span className="flex size-12 items-center justify-center rounded-xl border shadow-sm">
                  <Sparkles className="size-6 text-primary" />
                </span>
                <h1 className="text-xl font-semibold">{t('ai.ask.title')}</h1>
                <p className="max-w-md text-sm text-muted-foreground">
                  {canSearchNotes ? t('ai.ask.hint') : t('ai.ask.unavailable')}
                </p>
              </div>
              {canSearchNotes && composer}
              <p className="text-center text-xs text-muted-foreground">{t('ai.ask.disclaimer')}</p>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-6 px-6 py-8">
              {thread}
              <div ref={bottom} />
            </div>
          )}
        </div>
        {!empty && (
          <div className="mx-auto w-full max-w-3xl shrink-0 px-6 pb-6">
            {composer}
            <p className="mt-2 text-center text-xs text-muted-foreground">
              {t('ai.ask.disclaimer')}
            </p>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div
        className="flex-1 space-y-4 overflow-y-auto p-4"
        aria-live="polite"
        data-testid="assistant-messages"
      >
        {empty && (
          <div className="flex flex-col items-center gap-2 pt-16 text-center text-sm text-muted-foreground">
            <Sparkles className="size-6 text-primary" />
            <p>{canSearchNotes ? t('assistant.hint') : t('assistant.hintPageOnly')}</p>
          </div>
        )}
        {thread}
        <div ref={bottom} />
      </div>
      <form className="shrink-0 space-y-2 border-t p-3" onSubmit={onSubmit}>
        {input}
        <div className="flex items-center gap-2">
          {page ? (
            <label className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={usePage}
                onChange={(e) => setUsePage(e.target.checked)}
              />
              <span className="truncate">
                {t('assistant.usePage', { title: page.title || t('common.untitled') })}
              </span>
            </label>
          ) : (
            <span className="flex-1" />
          )}
          {newChat}
          {sendButton}
        </div>
      </form>
    </>
  );
}
