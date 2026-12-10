/**
 * Whiteboard pages (kind = "whiteboard", Excalidraw): their Yjs document holds, instead of the
 * editor fragment, the scene elements and the images they show.
 */

/** Y.Map element id → Excalidraw element (plain JSON, with `version` / `versionNonce`). */
export const WHITEBOARD_ELEMENTS = 'whiteboard-elements';
/** Y.Map Excalidraw file id → image stored in Novio. */
export const WHITEBOARD_FILES = 'whiteboard-files';

export interface WhiteboardFile {
  mimeType: string;
  /** Stable reference `/api/files/<id>` (resolved into a signed URL to be shown). */
  url: string;
  created: number;
}

/** What the server reads from an element: its text, for search, AI and the Markdown export. */
export interface WhiteboardElementLike {
  id: string;
  type: string;
  isDeleted?: boolean;
  text?: string;
  originalText?: string;
  fileId?: string | null;
  link?: string | null;
  x?: number;
  y?: number;
}

/**
 * Elements that show a web page or free HTML inside the drawing (Excalidraw "embeddable" and
 * "iframe"): never displayed, stored nor published by Novio, where anyone allowed to draw could
 * otherwise put foreign content (and scripts, in the mobile app) in front of the other readers.
 */
export function isEmbeddedContent(element: object): boolean {
  const { type } = element as { type?: unknown };
  return type === 'iframe' || type === 'embeddable';
}

/** Visible text of a whiteboard (text elements and labels), top to bottom then left to right. */
export function whiteboardText(elements: Iterable<WhiteboardElementLike>): string[] {
  const sorted = [...elements].sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0));
  const lines: string[] = [];
  for (const element of sorted) {
    if (element.isDeleted) continue;
    const text = (element.originalText ?? element.text ?? '').trim();
    if (text) lines.push(text);
  }
  return lines;
}
