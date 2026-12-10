import { describe, expect, it } from 'vitest';
import { whiteboardText } from './whiteboard';

describe('whiteboardText', () => {
  it('reads the visible texts top to bottom, then left to right', () => {
    expect(
      whiteboardText([
        { id: 'b', type: 'text', text: 'Bas', x: 0, y: 200 },
        { id: 'r', type: 'text', text: 'Droite', x: 300, y: 0 },
        { id: 'l', type: 'text', originalText: 'Gauche', text: 'Gau-\nche', x: 0, y: 0 },
        { id: 'd', type: 'text', text: 'Supprimé', isDeleted: true, x: 0, y: 0 },
        { id: 'r2', type: 'rectangle', x: 0, y: 100 },
      ]),
    ).toEqual(['Gauche', 'Droite', 'Bas']);
  });
});
