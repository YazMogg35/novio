import '@blocknote/core/fonts/inter.css';
import '@blocknote/mantine/style.css';
import './editor.css';
import { syntaxHighlighter } from '@blocknote/code-block';
import { CommentsExtension, DefaultThreadStoreAuth } from '@blocknote/core/comments';
import { withCollaboration, YjsThreadStore } from '@blocknote/core/yjs';
import { BlockNoteView } from '@blocknote/mantine';
import { useCreateBlockNote } from '@blocknote/react';
import { PAGE_FRAGMENT } from '@novio/shared';
import { useMemo } from 'react';
import * as Y from 'yjs';
import { useTheme } from '@/lib/theme';
import { PageLinkContext, schema, type PageLinkContextValue } from './schema';

interface Props {
  /** Yjs state encoded in base64 (version snapshot or public page). */
  ydoc: string | null;
  resolveFileUrl: (url: string) => Promise<string>;
  links: PageLinkContextValue;
  className?: string;
}

const decode = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** Read-only rendering of a stored document, without any network connection. */
export default function StaticViewer({ ydoc, resolveFileUrl, links, className }: Props) {
  const { resolved } = useTheme();
  const doc = useMemo(() => {
    const d = new Y.Doc();
    if (ydoc) Y.applyUpdate(d, decode(ydoc));
    return d;
  }, [ydoc]);

  const editor = useCreateBlockNote(
    withCollaboration({
      schema,
      extensions: [
        syntaxHighlighter,
        // Needed to understand comment marks present in the document (threads are not shown).
        CommentsExtension({
          threadStore: new YjsThreadStore(
            'viewer',
            doc.getMap('threads'),
            new DefaultThreadStoreAuth('viewer', 'comment'),
          ),
          resolveUsers: async (ids) => ids.map((id) => ({ id, username: '', avatarUrl: '' })),
        }),
      ],
      resolveFileUrl,
      collaboration: {
        fragment: doc.getXmlFragment(PAGE_FRAGMENT),
        user: { name: '', color: '#999' },
      },
    }),
    [doc],
  );

  return (
    <PageLinkContext value={links}>
      <BlockNoteView
        editor={editor}
        theme={resolved}
        editable={false}
        sideMenu={false}
        formattingToolbar={false}
        className={`novio-editor ${className ?? ''}`}
        data-testid="static-viewer"
      />
    </PageLinkContext>
  );
}
