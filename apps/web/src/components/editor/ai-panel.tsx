import type { AiAction, AiStreamEvent } from '@novio/shared';
import { Check, CornerDownLeft, Languages, RotateCcw, Sparkles, Square, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { MarkdownPreview } from '@/components/markdown-preview';
import { aiDraft } from '@/lib/ai-draft';
import { api, errorMessage } from '@/lib/api';
import { assistant } from '@/lib/assistant';
import { cn } from '@/lib/utils';
import type { NovioEditor } from './schema';

type Block = NovioEditor['document'][number];

/** Where the AI panel was opened: on a selection, or on an (empty) block at the cursor. */
export interface AiTarget {
  mode: 'selection' | 'cursor';
  /** Blocks covered by the selection, or the block at the cursor. */
  blocks: Block[];
  /** Selected text (selection mode). */
  selectedText: string;
  /** Document range of a selection, to replace exactly that text later. */
  range?: { from: number; to: number; text: string };
  /** Viewport position under the target. */
  top: number;
  left: number;
}

interface Request {
  /** Shown above the answer in the assistant panel. */
  label: string;
  action: AiAction;
  prompt?: string;
  language?: string;
  tone?: string;
}

const LANGUAGES = ['anglais', 'français', 'espagnol', 'allemand', 'italien', 'portugais'];
const TONES = ['professionnel', 'amical', 'direct', 'enthousiaste', 'formel'];

/** Plain text of the page, as context for the model (Markdown, lossy). */
async function pageMarkdown(editor: NovioEditor) {
  try {
    return (await editor.blocksToMarkdownLossy(editor.document)).slice(0, 50_000);
  } catch {
    return '';
  }
}

const DESKTOP = '(min-width: 768px)';

function useDocked(): boolean {
  const [docked, setDocked] = useState(() => window.matchMedia(DESKTOP).matches);
  useEffect(() => {
    const media = window.matchMedia(DESKTOP);
    const onChange = () => setDocked(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return docked;
}

export function AiPanel({
  editor,
  target,
  workspaceId,
  pageId,
  onClose,
}: {
  editor: NovioEditor;
  target: AiTarget;
  workspaceId: string;
  pageId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [prompt, setPrompt] = useState('');
  const [submenu, setSubmenu] = useState<'translate' | 'tone' | null>(null);
  const [output, setOutput] = useState('');
  const [status, setStatus] = useState<'idle' | 'streaming' | 'done' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<Request | null>(null);
  const controller = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelHeight, setPanelHeight] = useState(120);
  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const measure = () => setPanelHeight(el.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        controller.current?.abort();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      controller.current?.abort();
    };
  }, [onClose]);

  const run = async (request: Request) => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setLast(request);
    setOutput('');
    setError(null);
    setStatus('streaming');
    setSubmenu(null);
    try {
      const context = await pageMarkdown(editor);
      await api.ai.generate(
        {
          workspaceId,
          pageId,
          action: request.action,
          prompt: request.prompt,
          language: request.language,
          tone: request.tone,
          selection: target.mode === 'selection' ? target.selectedText : undefined,
          context,
        },
        (event: AiStreamEvent) => {
          if (event.type === 'delta') setOutput((o) => o + event.text);
          else if (event.type === 'error') {
            setError(event.message);
            setStatus('error');
          } else if (event.type === 'done') setStatus((s) => (s === 'error' ? s : 'done'));
        },
        abort.signal,
      );
      setStatus((s) => (s === 'streaming' ? 'done' : s));
    } catch (err) {
      if (abort.signal.aborted) {
        setStatus('done');
        return;
      }
      setError(errorMessage(err));
      setStatus('error');
    }
  };

  const toBlocks = async () =>
    (await editor.tryParseMarkdownToBlocks(output)) as Parameters<NovioEditor['insertBlocks']>[0];

  const insertBelow = async () => {
    const blocks = await toBlocks();
    const anchor = target.blocks.at(-1)!;
    const isEmptyAnchor =
      target.mode === 'cursor' && Array.isArray(anchor.content) && anchor.content.length === 0;
    if (isEmptyAnchor) editor.replaceBlocks([anchor], blocks);
    else editor.insertBlocks(blocks, anchor, 'after');
    onClose();
  };

  const replace = async () => {
    const blocks = await toBlocks();
    const single = blocks.length === 1 && blocks[0]!.type === 'paragraph';
    if (single && target.blocks.length === 1) {
      // Partial selection inside one block: replace only the selected text (selected again: the
      // focus may have moved since, e.g. to the assistant panel).
      const range = target.range;
      const tiptap = editor._tiptapEditor;
      if (range) {
        const size = tiptap.state.doc.content.size;
        const still =
          range.to <= size &&
          tiptap.state.doc.textBetween(range.from, range.to, '\n') === range.text;
        if (!still) return insertBelow(); // edited meanwhile: never overwrite other text
        tiptap.commands.setTextSelection({ from: range.from, to: range.to });
      }
      editor.focus();
      editor.insertInlineContent(
        (blocks[0]!.content ?? []) as Parameters<NovioEditor['insertInlineContent']>[0],
      );
    } else {
      editor.replaceBlocks(target.blocks, blocks);
    }
    onClose();
  };

  const actions: { action: AiAction; label: string; sub?: 'translate' | 'tone' }[] =
    target.mode === 'selection'
      ? [
          { action: 'improve', label: t('ai.actions.improve') },
          { action: 'fix', label: t('ai.actions.fix') },
          { action: 'shorter', label: t('ai.actions.shorter') },
          { action: 'longer', label: t('ai.actions.longer') },
          { action: 'simplify', label: t('ai.actions.simplify') },
          { action: 'translate', label: t('ai.actions.translate'), sub: 'translate' },
          { action: 'tone', label: t('ai.actions.tone'), sub: 'tone' },
          { action: 'summarize', label: t('ai.actions.summarize') },
          { action: 'actions', label: t('ai.actions.actions') },
        ]
      : [
          { action: 'continue', label: t('ai.actions.continue') },
          { action: 'summarize', label: t('ai.actions.summarizePage') },
          { action: 'actions', label: t('ai.actions.actionsPage') },
        ];

  // Desktop: the answer goes to the right-hand assistant panel (like a conversation); the
  // popover near the text is only used to choose the action. Phones keep everything here.
  const latest = useRef({ insertBelow, replace, run, last, onClose });
  latest.current = { insertBelow, replace, run, last, onClose };
  // Only where an assistant panel exists (not in the editor embedded in the mobile app).
  const docked = useDocked() && aiDraft.hasHost();
  const sent = docked && status !== 'idle';
  const assistantWasOpen = useRef<boolean | null>(null);
  useEffect(() => {
    if (!sent || !last) return;
    if (assistantWasOpen.current === null) {
      assistantWasOpen.current = assistant.isOpen();
      assistant.show();
    }
    aiDraft.set({
      label: last.label,
      output,
      status,
      error,
      canReplace: target.mode === 'selection',
      insert: () => void latest.current.insertBelow(),
      replace: () => void latest.current.replace(),
      retry: () => {
        const l = latest.current.last;
        if (l) void latest.current.run(l);
      },
      stop: () => controller.current?.abort(),
      discard: () => latest.current.onClose(),
    });
  }, [sent, last, output, status, error, target.mode]);
  useEffect(
    () => () => {
      aiDraft.set(null);
      if (assistantWasOpen.current === false) assistant.hide();
    },
    [],
  );
  if (sent) return null;

  const width = Math.min(640, window.innerWidth - 32);
  const left = Math.max(16, Math.min(target.left, window.innerWidth - width - 16));
  // Under the target, moved up as the answer grows so the panel always stays in the window.
  const top = Math.max(16, Math.min(target.top, window.innerHeight - panelHeight - 16));

  return (
    <div
      ref={panelRef}
      className="fixed z-50 flex flex-col rounded-xl border bg-popover text-popover-foreground shadow-2xl print:hidden"
      style={{ top, left, width, maxHeight: 'calc(100dvh - 32px)' }}
      role="dialog"
      aria-label={t('ai.button')}
      data-testid="ai-panel"
    >
      {(status !== 'idle' || output) && (
        <div
          className="min-h-0 shrink overflow-y-auto border-b px-4 py-3 text-sm"
          style={{ maxHeight: '50dvh' }}
          aria-live="polite"
        >
          {output ? (
            <div data-testid="ai-output">
              <MarkdownPreview text={output} />
            </div>
          ) : status === 'streaming' ? (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Sparkles className="size-4 animate-pulse text-primary" /> {t('ai.thinking')}
            </p>
          ) : null}
          {error && (
            <p role="alert" className="mt-2 text-destructive">
              {error}
            </p>
          )}
        </div>
      )}

      <form
        className="flex items-center gap-2 px-3 py-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (prompt.trim())
            void run({ label: prompt.trim(), action: 'custom', prompt: prompt.trim() });
        }}
      >
        <Sparkles className="size-4 shrink-0 text-primary" />
        <input
          ref={input}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={
            target.mode === 'selection' ? t('ai.placeholderSelection') : t('ai.placeholder')
          }
          aria-label={t('ai.placeholder')}
          className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          disabled={status === 'streaming'}
        />
        {status === 'streaming' ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => controller.current?.abort()}
          >
            <Square /> {t('ai.stop')}
          </Button>
        ) : (
          <Button type="submit" size="icon" disabled={!prompt.trim()} aria-label={t('ai.send')}>
            <CornerDownLeft />
          </Button>
        )}
      </form>

      {status === 'done' && output && (
        <div className="flex flex-wrap gap-1 border-t px-2 py-2">
          <Button size="sm" onClick={() => void insertBelow()}>
            <Check /> {t('ai.insert')}
          </Button>
          {target.mode === 'selection' && (
            <Button size="sm" variant="secondary" onClick={() => void replace()}>
              {t('ai.replace')}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => last && void run(last)}>
            <RotateCcw /> {t('ai.retry')}
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>
            <X /> {t('ai.discard')}
          </Button>
        </div>
      )}

      {status === 'idle' && (
        <ul className="max-h-72 overflow-y-auto border-t p-1" role="menu">
          {!submenu &&
            actions.map((a) => (
              <li key={`${a.action}-${a.label}`}>
                <button
                  role="menuitem"
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted"
                  onClick={() =>
                    a.sub ? setSubmenu(a.sub) : void run({ label: a.label, action: a.action })
                  }
                >
                  {a.sub === 'translate' ? (
                    <Languages className="size-4 text-muted-foreground" />
                  ) : (
                    <Sparkles className="size-4 text-muted-foreground" />
                  )}
                  <span className="flex-1">{a.label}</span>
                  {a.sub && <span className="text-muted-foreground">›</span>}
                </button>
              </li>
            ))}
          {submenu &&
            (submenu === 'translate' ? LANGUAGES : TONES).map((value) => (
              <li key={value}>
                <button
                  role="menuitem"
                  className={cn('w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted')}
                  onClick={() =>
                    void run(
                      submenu === 'translate'
                        ? {
                            label: `${t('ai.actions.translate')} › ${t(`ai.languages.${value}`)}`,
                            action: 'translate',
                            language: value,
                          }
                        : {
                            label: `${t('ai.actions.tone')} › ${t(`ai.tones.${value}`)}`,
                            action: 'tone',
                            tone: value,
                          },
                    )
                  }
                >
                  {t(submenu === 'translate' ? `ai.languages.${value}` : `ai.tones.${value}`)}
                </button>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
