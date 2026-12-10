import { useMemo } from 'react';
import * as Y from 'yjs';
import { Board } from './whiteboard';

const decode = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** Read-only whiteboard from a saved state (public page, version history): no connection. */
export default function PublicWhiteboard({
  pageId,
  ydoc,
  resolveFileUrl,
}: {
  pageId: string;
  ydoc: string | null;
  resolveFileUrl: (url: string) => Promise<string>;
}) {
  const doc = useMemo(() => {
    const d = new Y.Doc();
    if (ydoc) Y.applyUpdate(d, decode(ydoc));
    return d;
  }, [ydoc]);
  return (
    <Board
      key={pageId}
      doc={doc}
      provider={null}
      workspaceId={null}
      pageId={pageId}
      readOnly
      resolveFileUrl={resolveFileUrl}
      user={null}
    />
  );
}
