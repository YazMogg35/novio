import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { PAGE_FRAGMENT } from '@novio/shared';
import { extractContent } from '../collab/extract';
import { getConverter } from './schema';

describe('BlockNote server conversion (spike)', () => {
  it('parses Markdown, stores it as Yjs and exports it back', async () => {
    const editor = getConverter();
    const md = [
      '# Titre',
      '',
      'Du **gras**, de l’*italique* et un [lien](https://example.com).',
      '',
      '- puce',
      '- [ ] tâche',
      '',
      '> citation',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |',
      '',
      '![logo](https://example.com/logo.png)',
    ].join('\n');
    const blocks = await editor.tryParseMarkdownToBlocks(md);
    const types = blocks.map((b) => b.type);
    expect(types).toContain('heading');
    expect(types).toContain('table');
    expect(types).toContain('codeBlock');
    const ydoc = editor.blocksToYDoc(blocks, PAGE_FRAGMENT);
    const text = extractContent(ydoc.getXmlFragment(PAGE_FRAGMENT)).text;
    expect(text).toContain('Titre');
    const back = editor.yDocToBlocks(ydoc, PAGE_FRAGMENT);
    const out = await editor.blocksToMarkdownLossy(back);
    console.log(out);
    expect(out).toContain('# Titre');
    expect(out).toContain('**gras**');
    void Y;
  });

  it('stores the canonical language of code blocks (the editor throws on aliases)', async () => {
    const editor = getConverter();
    const blocks = await editor.tryParseMarkdownToBlocks(
      [
        '```ts',
        'const x = 1;',
        '```',
        '',
        '```PY',
        'x = 1',
        '```',
        '',
        '```novio-unknown',
        'graph TD',
        '```',
      ].join('\n'),
    );
    const languages = blocks.map((b) => (b.type === 'codeBlock' ? b.props.language : null));
    expect(languages).toEqual(['typescript', 'python', 'novio-unknown']);
    expect(await editor.blocksToMarkdownLossy(blocks)).toContain('```novio-unknown');
  });

  it('reads Markdown with Windows line endings (CRLF): code blocks and lists', async () => {
    const md = [
      'Ouvrir :',
      '```',
      'https://x/admin/',
      '```',
      '',
      '* **Login** : `TCX`',
      '* Clé',
    ].join('\r\n');
    const blocks = await getConverter().tryParseMarkdownToBlocks(md);
    expect(blocks.map((b) => b.type)).toEqual([
      'paragraph',
      'codeBlock',
      'bulletListItem',
      'bulletListItem',
    ]);
    // No language on the fence: plain text, not the editor's default (JavaScript).
    expect(blocks[1]?.type === 'codeBlock' && blocks[1].props.language).toBe('text');
  });
});
