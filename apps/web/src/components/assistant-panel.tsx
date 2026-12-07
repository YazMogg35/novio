import { Check, ListTree, RotateCcw, Sparkles, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { Button } from '@/components/ui/button';
import { useAiStatus } from '@/lib/ai';
import { useAiDraft, useAiDraftHost, type AiDraft } from '@/lib/ai-draft';
import { assistant, useAssistant } from '@/lib/assistant';
import { cn } from '@/lib/utils';
import { AiChat } from './ai-chat';
import { MarkdownPreview } from './markdown-preview';

const isAskPage = (path: string) => /^\/w\/[^/]+\/ai(\/|$)/.test(path);

/** Right-hand panel: conversation with the AI (about the open page and the notes) and outline. */
export function AssistantPanel({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const { open, tab, page, headings } = useAssistant();
  const ai = useAiStatus();
  const canChat = Boolean(ai.data?.chat);
  const draft = useAiDraft();
  useAiDraftHost();
  // Not next to the full-page conversation ("Demander à mes notes"): one conversation at a time.
  const onAskPage = isAskPage(useLocation().pathname);
  if (!open || onAskPage) return null;
  return (
    <aside
      aria-label={t('assistant.title')}
      className="fixed inset-0 z-40 flex flex-col bg-background md:static md:z-auto md:w-[360px] md:shrink-0 md:border-l print:hidden"
    >
      <div className="flex h-11 shrink-0 items-center gap-1 border-b px-2">
        <div role="tablist" className="flex flex-1 gap-1">
          {canChat && (
            <TabButton
              active={tab === 'ai'}
              onClick={() => assistant.setTab('ai')}
              icon={<Sparkles />}
            >
              {t('assistant.ai')}
            </TabButton>
          )}
          <TabButton
            active={tab === 'outline' || !canChat}
            onClick={() => assistant.setTab('outline')}
            icon={<ListTree />}
          >
            {t('assistant.outline')}
          </TabButton>
        </div>
        <Button variant="ghost" size="icon" onClick={assistant.hide} aria-label={t('common.close')}>
          <X />
        </Button>
      </div>
      {draft && <DraftAnswer draft={draft} />}
      {tab === 'ai' && canChat ? (
        <AiChat
          key={workspaceId}
          variant="panel"
          workspaceId={workspaceId}
          page={page}
          canSearchNotes={Boolean(ai.data?.ask)}
        />
      ) : (
        <Outline headings={headings} hasPage={Boolean(page)} />
      )}
    </aside>
  );
}

/** Answer of an action launched from the editor (improve, translate…), with what to do with it. */
function DraftAnswer({ draft }: { draft: AiDraft }) {
  const { t } = useTranslation();
  return (
    <section
      aria-label={t('ai.draftTitle')}
      data-testid="ai-draft"
      className="flex max-h-[65%] shrink-0 flex-col border-b bg-muted/40"
    >
      <p className="flex shrink-0 items-center gap-2 px-4 pt-3 text-xs font-medium text-muted-foreground">
        <Sparkles className="size-3.5 text-primary" />
        <span className="truncate">{draft.label}</span>
      </p>
      <div className="min-h-0 overflow-y-auto px-4 py-2 text-sm" aria-live="polite">
        {draft.output ? (
          <div data-testid="ai-output">
            <MarkdownPreview text={draft.output} />
          </div>
        ) : draft.status === 'streaming' ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Sparkles className="size-4 animate-pulse text-primary" /> {t('ai.thinking')}
          </p>
        ) : null}
        {draft.error && (
          <p role="alert" className="mt-2 text-destructive">
            {draft.error}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap gap-1 px-3 pb-3 pt-1">
        {draft.status === 'streaming' ? (
          <Button size="sm" variant="secondary" onClick={draft.stop}>
            <Square /> {t('ai.stop')}
          </Button>
        ) : (
          <>
            {draft.output && (
              <Button size="sm" onClick={draft.insert}>
                <Check /> {t('ai.insert')}
              </Button>
            )}
            {draft.output && draft.canReplace && (
              <Button size="sm" variant="secondary" onClick={draft.replace}>
                {t('ai.replace')}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={draft.retry}>
              <RotateCcw /> {t('ai.retry')}
            </Button>
          </>
        )}
        <Button size="sm" variant="ghost" onClick={draft.discard}>
          <X /> {t('ai.discard')}
        </Button>
      </div>
    </section>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  children,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        'flex h-8 items-center gap-1.5 rounded-md px-2 text-sm [&_svg]:size-4',
        active ? 'bg-muted font-medium' : 'text-muted-foreground hover:bg-muted',
      )}
    >
      {icon}
      {children}
    </button>
  );
}

function Outline({
  headings,
  hasPage,
}: {
  headings: { id: string; level: number; text: string }[];
  hasPage: boolean;
}) {
  const { t } = useTranslation();
  if (!hasPage || headings.length === 0) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {t(hasPage ? 'assistant.noHeadings' : 'assistant.noPage')}
      </p>
    );
  }
  const min = Math.min(...headings.map((h) => h.level));
  return (
    <nav aria-label={t('assistant.outline')} className="flex-1 overflow-y-auto p-2">
      {headings.map((h) => (
        <button
          key={h.id}
          type="button"
          onClick={() =>
            document
              .querySelector(`.novio-editor [data-id="${CSS.escape(h.id)}"]`)
              ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }
          style={{ paddingLeft: 8 + (h.level - min) * 14 }}
          className="block w-full truncate rounded py-1 pr-2 text-left text-sm hover:bg-muted"
        >
          {h.text || t('common.untitled')}
        </button>
      ))}
    </nav>
  );
}

/** Floating button opening the assistant (bottom right). */
export function AssistantButton() {
  const { t } = useTranslation();
  const { open } = useAssistant();
  const ai = useAiStatus();
  // Not on the full-page conversation ("Demander à mes notes"): one conversation at a time.
  const onAskPage = isAskPage(useLocation().pathname);
  if (open || !ai.data?.chat || onAskPage) return null;
  return (
    <button
      type="button"
      onClick={() => assistant.show('ai')}
      aria-label={t('assistant.open')}
      title={t('assistant.open')}
      className="fixed bottom-5 right-5 z-30 flex size-11 items-center justify-center rounded-full border bg-background text-primary shadow-lg hover:bg-muted print:hidden"
    >
      <Sparkles className="size-5" />
    </button>
  );
}
