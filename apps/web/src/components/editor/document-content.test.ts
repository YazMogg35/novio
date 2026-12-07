import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { hasDocumentContent } from './document-content';

/** BlockNote structure: blockGroup > blockContainer > <block> > text. */
function page(build: (group: Y.XmlElement) => void) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment('page');
  const group = new Y.XmlElement('blockGroup');
  fragment.insert(0, [group]);
  build(group);
  return fragment;
}

function block(group: Y.XmlElement, type: string, text = '') {
  const container = new Y.XmlElement('blockContainer');
  const content = new Y.XmlElement(type);
  group.push([container]);
  container.insert(0, [content]);
  content.insert(0, [new Y.XmlText(text)]);
}

describe('hasDocumentContent', () => {
  it('is false for a new document', () => {
    expect(hasDocumentContent(new Y.Doc().getXmlFragment('page'))).toBe(false);
    expect(hasDocumentContent(page((g) => block(g, 'paragraph')))).toBe(false);
  });

  it('is true as soon as there is text', () => {
    expect(
      hasDocumentContent(page((g) => (block(g, 'paragraph'), block(g, 'paragraph', 'a')))),
    ).toBe(true);
  });

  it('is true for any other block, even without text', () => {
    expect(hasDocumentContent(page((g) => block(g, 'image')))).toBe(true);
    expect(hasDocumentContent(page((g) => block(g, 'heading')))).toBe(true);
  });
});
