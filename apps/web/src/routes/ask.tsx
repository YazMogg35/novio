import { MessageSquarePlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import {
  AiChat,
  askConversationKey,
  getConversationId,
  showConversation,
} from '@/components/ai-chat';
import { AiHistory } from '@/components/ai-history';
import { Button } from '@/components/ui/button';
import { useAiStatus } from '@/lib/ai';
import { api, errorMessage } from '@/lib/api';
import { assistant } from '@/lib/assistant';
import { tabs } from '@/lib/tabs';
import { useWorkspaceContext } from './outlet-context';

/**
 * "Demander à mes notes": a full-page conversation about all the notes of the workspace, saved
 * on the server (`/w/:workspaceId/ai/:conversationId`).
 */
export function AskPage() {
  const { t } = useTranslation();
  const { workspace } = useWorkspaceContext();
  const { conversationId } = useParams();
  const ai = useAiStatus();
  const navigate = useNavigate();
  const key = askConversationKey(workspace.id);
  const base = `/w/${workspace.id}/ai`;
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    document.title = `${t('ai.ask.title')} · Novio`;
  }, [t]);
  // One conversation at a time: the side panel closes here.
  useEffect(() => assistant.hide(), []);

  // The conversation in the address is shown (read from the server when needed); without one,
  // the last conversation of this session is resumed.
  useEffect(() => {
    const shown = getConversationId(key);
    if (!conversationId) {
      if (shown) void navigate(`${base}/${shown}`, { replace: true });
      return;
    }
    if (shown === conversationId) return;
    let cancelled = false;
    setLoading(true);
    api.ai
      .conversation(conversationId)
      .then((saved) => !cancelled && showConversation(key, saved))
      .catch((err: unknown) => {
        if (cancelled) return;
        toast.error(errorMessage(err));
        showConversation(key, null);
        void navigate(base, { replace: true });
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [conversationId, key, base, navigate]);

  if (ai.data && !ai.data.chat) return <Navigate to={`/w/${workspace.id}`} replace />;
  const startNew = () => {
    showConversation(key, null);
    void navigate(base);
  };
  return (
    <AiChat
      variant="page"
      workspaceId={workspace.id}
      page={null}
      canSearchNotes={Boolean(ai.data?.ask)}
      loading={loading}
      onConversation={(id) => void navigate(`${base}/${id}`, { replace: true })}
      header={
        <>
          <AiHistory
            workspaceId={workspace.id}
            currentId={conversationId ?? null}
            onOpen={(id) => void navigate(`${base}/${id}`)}
            onDeleted={startNew}
          />
          {conversationId && (
            <Button variant="ghost" size="sm" onClick={startNew}>
              <MessageSquarePlus />
              {t('assistant.newChat')}
            </Button>
          )}
        </>
      }
      // A cited page opens next to the conversation on a computer (it stays visible).
      openPage={(pageId) =>
        window.matchMedia('(min-width: 768px)').matches
          ? tabs.split(pageId)
          : void navigate(`/w/${workspace.id}/p/${pageId}`)
      }
    />
  );
}
