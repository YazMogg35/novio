import { describe, expect, it } from 'vitest';
import { dataUrlBlob, dataUrlBytes } from './data-url';

describe('data: addresses', () => {
  it('decodes base64 and plain contents, with their type', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    expect([...dataUrlBytes(png)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const blob = dataUrlBlob(png);
    expect(blob.type).toBe('image/png');
    expect(blob.size).toBe(8);
    const svg = dataUrlBlob('data:image/svg+xml,%3Csvg%2F%3E');
    expect(svg.type).toBe('image/svg+xml');
    expect(new TextDecoder().decode(dataUrlBytes('data:image/svg+xml,%3Csvg%2F%3E'))).toBe(
      '<svg/>',
    );
  });
});
