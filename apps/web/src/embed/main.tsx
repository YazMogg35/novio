// Text editor embedded in the mobile app (assets/editor/editor.html). See app.tsx.
import PageEditor from '@/components/editor/page-editor';
import { renderEmbed, type EmbedContentProps } from './app';

function Editor({ init, persistence, onStatus, onContentChange }: EmbedContentProps) {
  return (
    <PageEditor
      pageId={init.pageId}
      workspaceId={init.workspaceId}
      readOnly={init.readOnly}
      persistence={persistence}
      onStatus={onStatus}
      onContentChange={onContentChange}
    />
  );
}

renderEmbed(Editor);
