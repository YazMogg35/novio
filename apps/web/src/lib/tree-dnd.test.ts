import { describe, expect, it } from 'vitest';
import { dropZoneFor, isInSubtree, moveForDrop } from './tree-dnd';

const target = {
  id: 'b',
  parentId: null,
  visibility: 'workspace' as const,
  siblings: ['a', 'b', 'c'],
};

describe('sidebar drag and drop', () => {
  it('maps pointer position to a drop zone', () => {
    expect(dropZoneFor(2, 30)).toBe('before');
    expect(dropZoneFor(15, 30)).toBe('inside');
    expect(dropZoneFor(28, 30)).toBe('after');
  });

  it('computes move bodies relative to siblings', () => {
    expect(moveForDrop('c', target, 'before')).toEqual({
      parentId: null,
      afterId: 'a',
      visibility: 'workspace',
    });
    expect(moveForDrop('c', target, 'after')).toEqual({
      parentId: null,
      afterId: 'b',
      visibility: 'workspace',
    });
    expect(moveForDrop('c', { ...target, id: 'a' }, 'before')).toEqual({
      parentId: null,
      afterId: null,
      visibility: 'workspace',
    });
    expect(moveForDrop('c', target, 'inside')).toEqual({ parentId: 'b' });
    // Moving "a" just before "b" skips itself when looking for the previous sibling.
    expect(moveForDrop('a', target, 'before')).toEqual({
      parentId: null,
      afterId: null,
      visibility: 'workspace',
    });
    expect(moveForDrop('b', target, 'inside')).toBeNull();
    expect(moveForDrop('x', { ...target, parentId: 'p' }, 'after')).toEqual({
      parentId: 'p',
      afterId: 'b',
    });
  });

  it('detects drops into the dragged subtree', () => {
    const parents: Record<string, string | null> = { a: null, b: 'a', c: 'b' };
    expect(isInSubtree('a', 'c', (id) => parents[id])).toBe(true);
    expect(isInSubtree('c', 'a', (id) => parents[id])).toBe(false);
  });
});
