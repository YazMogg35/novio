import { generateKeyBetween } from 'fractional-indexing';

/**
 * Fractional index helpers used to order siblings (pages, favorites) without
 * renumbering: a new key is generated strictly between its two neighbours.
 */
export function positionBetween(before: string | null, after: string | null): string {
  return generateKeyBetween(before, after);
}

export function positionAfter(last: string | null): string {
  return generateKeyBetween(last, null);
}

export function comparePositions(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Name of the Y.XmlFragment holding a page's BlockNote document (client and server must agree). */
export const PAGE_FRAGMENT = 'document-store';

/** Yjs document name of a page on the collaboration server. */
export const pageDocumentName = (pageId: string) => `page:${pageId}`;
