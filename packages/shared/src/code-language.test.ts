import { describe, expect, it } from 'vitest';
import { canonicalCodeLanguage } from './code-language';

const supported = {
  text: { name: 'Plain Text', aliases: ['txt', 'plaintext'] },
  typescript: { name: 'TypeScript', aliases: ['typescript', 'ts'] },
  python: { name: 'Python', aliases: ['python', 'py'] },
};

describe('canonicalCodeLanguage', () => {
  it('maps aliases and case variants to the key', () => {
    expect(canonicalCodeLanguage('ts', supported, 'text')).toBe('typescript');
    expect(canonicalCodeLanguage(' PY ', supported, 'text')).toBe('python');
    expect(canonicalCodeLanguage('TypeScript', supported, 'text')).toBe('typescript');
    expect(canonicalCodeLanguage('typescript', supported, 'text')).toBe('typescript');
  });

  it('gives the fallback for unknown or empty languages', () => {
    expect(canonicalCodeLanguage('mermaid', supported, 'text')).toBe('text');
    expect(canonicalCodeLanguage('', supported, 'text')).toBe('text');
    expect(canonicalCodeLanguage(undefined, supported, undefined)).toBeUndefined();
  });
});
