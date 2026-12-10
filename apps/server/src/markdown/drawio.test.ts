import { PAGE_FRAGMENT } from '@novio/shared';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { extractDocument } from '../collab/extract';
import { documentMarkdown } from '../modules/pages/content';
import { getConverter } from './schema';

const FILE = '01a25c7d-38ea-77ff-a516-4e8bb37515f2';

describe('draw.io diagrams', () => {
  it('keep their picture as a file of the page, their texts for search and AI', async () => {
    const doc = getConverter().blocksToYDoc(
      [
        { type: 'paragraph', content: 'Infrastructure :' },
        {
          type: 'drawio',
          props: { url: `/api/files/${FILE}`, caption: '', text: 'Serveur web\nBase de données' },
        },
      ] as never,
      PAGE_FRAGMENT,
    );
    // The PNG is a file of the page: access, public links and clean-up follow it.
    const extracted = extractDocument(doc);
    expect(extracted.fileIds).toEqual([FILE]);
    // Its texts are searchable and given to the AI, one line each.
    expect(extracted.text).toBe('Infrastructure :\nServeur web\nBase de données');
    const markdown = await documentMarkdown(Buffer.from(Y.encodeStateAsUpdate(doc)));
    expect(markdown).toBe('Infrastructure :\n\nSchéma draw.io : Serveur web, Base de données');
  });
});
