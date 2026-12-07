import { describe, expect, it } from 'vitest';
import { comparePositions, positionAfter, positionBetween } from './position';
import { buildTree } from './tree';

describe('fractional positions', () => {
  it('generates strictly ordered keys', () => {
    const a = positionAfter(null);
    const c = positionAfter(a);
    const b = positionBetween(a, c);
    expect(comparePositions(a, b)).toBe(-1);
    expect(comparePositions(b, c)).toBe(-1);
  });

  it('supports repeated insertion at the head', () => {
    let first = positionAfter(null);
    for (let i = 0; i < 50; i++) {
      const next = positionBetween(null, first);
      expect(next < first).toBe(true);
      first = next;
    }
  });
});

describe('buildTree', () => {
  it('nests and orders children, promoting orphans to roots', () => {
    const tree = buildTree([
      { id: 'b', parentId: null, position: 'a1' },
      { id: 'a', parentId: null, position: 'a0' },
      { id: 'c', parentId: 'a', position: 'a0' },
      { id: 'orphan', parentId: 'missing', position: 'a2' },
    ]);
    expect(tree.map((n) => n.id)).toEqual(['a', 'b', 'orphan']);
    expect(tree[0]?.children.map((n) => n.id)).toEqual(['c']);
  });
});
