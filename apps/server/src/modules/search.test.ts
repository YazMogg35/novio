import { describe, expect, it } from 'vitest';
import { highlightSnippet, toPrefixTsQuery } from './search';

describe('search helpers', () => {
  it('builds prefix tsqueries from free text', () => {
    expect(toPrefixTsQuery('Réun  lanc!')).toBe('réun:* & lanc:*');
    expect(toPrefixTsQuery(" ' & | ")).toBeNull();
  });

  it('highlights accent-insensitive prefixes while keeping the original text', () => {
    expect(highlightSnippet('Décisions : migrer la base.', 'decision migr')).toBe(
      '««Décisions»» : ««migrer»» la base.',
    );
    expect(highlightSnippet('(Œuvre) complète', 'complet')).toBe('(Œuvre) ««complète»»');
    expect(highlightSnippet('rien à voir', 'zèbre')).toBe('');
  });

  it('centres long texts on the first match', () => {
    const text = `${'mot '.repeat(30)}cible ${'fin '.repeat(30)}`;
    const out = highlightSnippet(text, 'cible');
    expect(out.startsWith('… mot')).toBe(true);
    expect(out).toContain('««cible»»');
    expect(out.endsWith('…')).toBe(true);
  });
});
