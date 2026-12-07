import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { extractContent } from './extract';

function block(type: string, text: string, attrs: Record<string, string> = {}) {
  const container = new Y.XmlElement('blockContainer');
  const content = new Y.XmlElement(type);
  for (const [k, v] of Object.entries(attrs)) content.setAttribute(k, v);
  const t = new Y.XmlText();
  content.insert(0, [t]);
  container.insert(0, [content]);
  return { container, content, text: t, value: text };
}

describe('extractContent', () => {
  it('extracts text line by line, including formatted runs and page links', () => {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment('document-store');
    const group = new Y.XmlElement('blockGroup');
    fragment.insert(0, [group]);

    const h = block('heading', '', { level: '1' });
    const p = block('paragraph', '');
    const mention = new Y.XmlElement('pageMention');
    mention.setAttribute('pageId', '01923456-7890-7abc-8def-0123456789ab');
    mention.setAttribute('title', 'Roadmap');
    const person = new Y.XmlElement('userMention');
    person.setAttribute('userId', '01923456-7890-7abc-8def-0123456789cd');
    person.setAttribute('name', 'Bob');
    p.content.insert(1, [mention, person, new Y.XmlText()]);
    const img = new Y.XmlElement('blockContainer');
    const image = new Y.XmlElement('image');
    image.setAttribute('url', '/api/files/01923456-7890-7abc-8def-0123456789ef');
    img.insert(0, [image]);
    group.insert(0, [h.container, p.container, img]);
    h.text.insert(0, 'Réunion   de lancement');
    p.text.insert(0, 'Voir ');
    p.text.insert(5, 'la page', { bold: true });

    const out = extractContent(fragment);
    expect(out.text).toBe('Réunion de lancement\nVoir la pageRoadmap@Bob');
    expect(out.pageLinks).toEqual(['01923456-7890-7abc-8def-0123456789ab']);
    expect(out.userMentions).toEqual(['01923456-7890-7abc-8def-0123456789cd']);
    expect(out.fileIds).toEqual(['01923456-7890-7abc-8def-0123456789ef']);
  });

  it('returns empty content for an empty document', () => {
    expect(extractContent(new Y.Doc().getXmlFragment('document-store'))).toEqual({
      text: '',
      pageLinks: [],
      userMentions: [],
      fileIds: [],
    });
  });
});
