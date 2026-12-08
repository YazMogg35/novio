import { describe, expect, it } from 'vitest';
import { buildTree, compareTitles } from './tree';

describe('alphabetical order of a folder', () => {
  it('sorts the children of a "title" folder, other levels keep their positions', () => {
    const tree = buildTree([
      {
        id: 'f',
        parentId: null,
        position: 'a0',
        title: 'Dossier',
        childrenOrder: 'title' as const,
      },
      { id: 'z', parentId: 'f', position: 'a0', title: 'Zèbre' },
      { id: 'e', parentId: 'f', position: 'a1', title: 'éléphant' },
      { id: 'n', parentId: 'f', position: 'a2', title: '' },
      { id: 'c10', parentId: 'f', position: 'a3', title: 'Chapitre 10' },
      { id: 'c2', parentId: 'f', position: 'a4', title: 'Chapitre 2' },
      { id: 'sub-b', parentId: 'z', position: 'a0', title: 'B' },
      { id: 'sub-a', parentId: 'z', position: 'a1', title: 'A' },
    ]);
    const folder = tree[0]!;
    expect(folder.children.map((c) => c.id)).toEqual(['c2', 'c10', 'e', 'z', 'n']);
    // "Zèbre" is not alphabetical itself: its children stay in manual order.
    expect(folder.children[3]!.children.map((c) => c.id)).toEqual(['sub-b', 'sub-a']);
  });

  it('ignores case and accents', () => {
    expect(compareTitles('abc', 'ABC')).toBe(0);
    expect(compareTitles('Écrire', 'ecrire')).toBe(0);
    expect(compareTitles('', 'a')).toBeGreaterThan(0);
  });
});
