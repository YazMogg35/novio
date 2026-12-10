// Whiteboard embedded in the mobile app (assets/editor/whiteboard.html): a file of its own, so that
// the text editor loaded for every other page stays light. See app.tsx.
// Before Excalidraw (module evaluation order).
import '@/lib/whiteboard-assets-embed';
import Whiteboard from '@/components/whiteboard/whiteboard';
import { renderEmbed, type EmbedContentProps } from './app';

function Board({ init, persistence, onStatus, onContentChange }: EmbedContentProps) {
  return (
    <Whiteboard
      pageId={init.pageId}
      workspaceId={init.workspaceId}
      readOnly={init.readOnly}
      persistence={persistence}
      onStatus={onStatus}
      onContentChange={onContentChange}
    />
  );
}

renderEmbed(Board, true);
