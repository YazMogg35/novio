import { describe, expect, it } from 'vitest';
import { base64ToBytes, bytesToBase64 } from './embed-bridge';

describe('base64', () => {
  it('matches the standard encoding and round-trips every length', () => {
    for (let len = 0; len < 40; len++) {
      const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 97 + len) & 255);
      const b64 = bytesToBase64(bytes);
      expect(b64).toBe(Buffer.from(bytes).toString('base64'));
      expect([...base64ToBytes(b64)]).toEqual([...bytes]);
    }
  });
});
