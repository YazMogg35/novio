import * as Y from 'yjs';

/** Structure of an empty BlockNote document (blocks without text or media). */
const STRUCTURAL = new Set(['blockGroup', 'blockContainer', 'paragraph']);

/** Whether a page document holds anything: text, or any block other than an empty paragraph. */
export function hasDocumentContent(node: Y.XmlFragment | Y.XmlElement): boolean {
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlText) {
      if (child.length > 0) return true;
    } else if (child instanceof Y.XmlElement) {
      if (!STRUCTURAL.has(child.nodeName) || hasDocumentContent(child)) return true;
    }
  }
  return false;
}
