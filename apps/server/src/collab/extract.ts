import {
  PAGE_FRAGMENT,
  WHITEBOARD_ELEMENTS,
  WHITEBOARD_FILES,
  whiteboardText,
  type WhiteboardElementLike,
  type WhiteboardFile,
} from '@novio/shared';
import * as Y from 'yjs';

/** Block-level node names after which a line break is inserted in the plain-text projection. */
const LINE_BREAK_NODES = new Set([
  'paragraph',
  'heading',
  'quote',
  'codeBlock',
  'bulletListItem',
  'numberedListItem',
  'checkListItem',
  'toggleListItem',
  'callout',
  'tableParagraph',
  'tableHeader',
  'tableCell',
]);

export interface ExtractedContent {
  text: string;
  /** Pages referenced by page-link inline content. */
  pageLinks: string[];
  /** Users mentioned with @name. */
  userMentions: string[];
  /** Uploaded files referenced by blocks (`/api/files/<id>` URLs). */
  fileIds: string[];
}

const FILE_URL = /^\/api\/files\/([0-9a-f-]{36})$/i;

/**
 * Walks a BlockNote Y.XmlFragment and returns its plain text (for full-text search and AI)
 * and the ids of linked pages (for backlinks), without needing an editor instance.
 */
export function extractContent(fragment: Y.XmlFragment): ExtractedContent {
  const lines: string[] = [];
  let current = '';
  const links = new Set<string>();
  const mentions = new Set<string>();
  const files = new Set<string>();
  const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

  const flush = () => {
    const line = current.replace(/\s+/g, ' ').trim();
    if (line) lines.push(line);
    current = '';
  };

  const walk = (node: Y.XmlElement | Y.XmlText | Y.XmlFragment | Y.XmlHook) => {
    if (node instanceof Y.XmlText) {
      for (const op of node.toDelta() as { insert: unknown }[]) {
        if (typeof op.insert === 'string') current += op.insert;
      }
      return;
    }
    if (node instanceof Y.XmlElement) {
      if (node.nodeName === 'pageMention') {
        const id = node.getAttribute('pageId');
        if (isUuid(id)) links.add(id);
        const title = node.getAttribute('title');
        if (typeof title === 'string') current += title;
        return;
      }
      if (node.nodeName === 'userMention') {
        const id = node.getAttribute('userId');
        if (isUuid(id)) mentions.add(id);
        const name = node.getAttribute('name');
        if (typeof name === 'string') current += `@${name}`;
        return;
      }
      // draw.io diagram: its texts (saved with the block) are lines of the page.
      if (node.nodeName === 'drawio') {
        flush();
        const text = node.getAttribute('text');
        if (typeof text === 'string')
          for (const line of text.split('\n')) {
            current = line;
            flush();
          }
      }
      for (const value of Object.values(node.getAttributes())) {
        const match = typeof value === 'string' ? FILE_URL.exec(value) : null;
        if (match) files.add(match[1]!.toLowerCase());
      }
      for (const child of node.toArray()) walk(child);
      if (LINE_BREAK_NODES.has(node.nodeName)) flush();
      return;
    }
    if (node instanceof Y.XmlFragment) for (const child of node.toArray()) walk(child);
  };

  walk(fragment);
  flush();
  return {
    text: lines.join('\n'),
    pageLinks: [...links],
    userMentions: [...mentions],
    fileIds: [...files],
  };
}

/**
 * Whole page document: the editor fragment, plus the elements and images of a whiteboard page
 * (text of its shapes for search and AI, images kept by the orphan-file clean-up).
 */
export function extractDocument(doc: Y.Doc): ExtractedContent {
  const content = extractContent(doc.getXmlFragment(PAGE_FRAGMENT));
  const elements = doc.getMap<WhiteboardElementLike>(WHITEBOARD_ELEMENTS);
  if (elements.size === 0) return content;
  const files = new Set(content.fileIds);
  doc.getMap<WhiteboardFile>(WHITEBOARD_FILES).forEach((file) => {
    const match = typeof file?.url === 'string' ? FILE_URL.exec(file.url) : null;
    if (match) files.add(match[1]!.toLowerCase());
  });
  return {
    ...content,
    text: [content.text, ...whiteboardText(elements.values())].filter(Boolean).join('\n'),
    fileIds: [...files],
  };
}
