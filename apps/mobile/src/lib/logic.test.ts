import type { PageSummary } from '@novio/shared';
import { describe, expect, it } from 'vitest';
import {
  isPageId,
  listView,
  normalizeServerUrl,
  noteFromShare,
  pagesForView,
  sectionOf,
  serverKey,
  shiftDay,
  visibleRows,
  weekOf,
  withoutRemoved,
} from './logic';

const page = (
  id: string,
  parentId: string | null,
  extra: Partial<PageSummary> = {},
): PageSummary => ({
  id,
  workspaceId: 'w',
  parentId,
  position: id,
  kind: 'page',
  title: id,
  icon: null,
  visibility: 'workspace',
  ownerId: null,
  isTemplate: false,
  locked: false,
  childrenOrder: 'manual',
  values: {},
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});

describe('normalizeServerUrl', () => {
  it('adds https and strips trailing slashes', () => {
    expect(normalizeServerUrl(' notes.example.com/ ')).toBe('https://notes.example.com');
    expect(normalizeServerUrl('http://192.168.1.10:8081')).toBe('http://192.168.1.10:8081');
    expect(normalizeServerUrl('https://example.com/novio//')).toBe('https://example.com/novio');
  });
  it('rejects other schemes and garbage', () => {
    expect(normalizeServerUrl('ftp://example.com')).toBeNull();
    expect(normalizeServerUrl('')).toBeNull();
    expect(normalizeServerUrl('http://')).toBeNull();
  });
});

describe('noteFromShare', () => {
  it('uses the shared title and appends the link', () => {
    expect(
      noteFromShare({ text: 'À lire', webUrl: 'https://a.b/c', title: 'Article' }, 'X'),
    ).toEqual({
      title: 'Article',
      markdown: 'À lire\n\nhttps://a.b/c',
    });
  });
  it('falls back to the first line, then the URL, then the default title', () => {
    expect(noteFromShare({ text: '\nIdée\nsuite' }, 'X').title).toBe('Idée');
    expect(noteFromShare({ text: 'https://a.b', webUrl: 'https://a.b' }, 'X')).toEqual({
      title: 'https://a.b',
      markdown: 'https://a.b',
    });
    expect(noteFromShare({}, 'Partage')).toEqual({ title: 'Partage', markdown: '' });
  });
});

describe('visibleRows', () => {
  const pages = [
    page('a', null),
    page('b', 'a'),
    page('c', 'b'),
    page('t', null, { isTemplate: true }),
    page('o', 'hidden'),
  ];
  it('shows children of expanded pages only and hides templates', () => {
    expect(visibleRows(pages, new Set()).map((r) => r.page.id)).toEqual(['a', 'o']);
    const rows = visibleRows(pages, new Set(['a', 'b']));
    expect(rows.map((r) => [r.page.id, r.depth, r.hasChildren])).toEqual([
      ['a', 0, true],
      ['b', 1, true],
      ['c', 2, false],
      ['o', 0, false],
    ]);
  });
  it('lists database rows in their database, not in the tree', () => {
    const list = [
      page('db', null, { kind: 'database' }),
      page('r', 'db', { kind: 'db_row' }),
      page('lone', 'x', { kind: 'db_row' }),
    ];
    expect(visibleRows(list, new Set(['db'])).map((r) => [r.page.id, r.hasChildren])).toEqual([
      ['db', false],
      ['lone', false],
    ]);
  });
  it('sorts pages into sidebar sections', () => {
    expect(sectionOf(page('p', null, { visibility: 'private', ownerId: 'me' }), 'me', false)).toBe(
      'private',
    );
    expect(sectionOf(page('p', null, { visibility: 'private', ownerId: 'x' }), 'me', false)).toBe(
      'sharedWithMe',
    );
    expect(sectionOf(page('p', null), 'me', true)).toBe('sharedWithMe');
    expect(sectionOf(page('p', null), 'me', false)).toBe('shared');
  });
});

it('serverKey is stable and file-name safe', () => {
  expect(serverKey('https://notes.example.com')).toMatch(/^notes_example_com_[0-9a-f]+$/);
  expect(serverKey('https://a.com')).not.toBe(serverKey('https://b.com'));
});

describe('pages lists', () => {
  const tags = {
    id: 'tags',
    name: 'Tags',
    type: 'multi_select' as const,
    options: [{ id: 'home', name: 'Maison', color: 'blue' as const }],
  };
  const list = [
    page('old', null, {
      title: 'Ancienne',
      values: { tags: ['home'] },
      updatedAt: '2026-01-01T00:00:00.000Z',
    }),
    page('new', null, {
      title: 'Récente',
      values: { tags: ['home'] },
      updatedAt: '2026-06-01T00:00:00.000Z',
    }),
    page('other', null, { title: 'Autre', updatedAt: '2026-07-01T00:00:00.000Z' }),
    page('row', 'db', { kind: 'db_row', values: { tags: ['home'] } }),
    page('tpl', null, { isTemplate: true, values: { tags: ['home'] } }),
  ];
  it('filters by tag, hides rows and templates, most recent first', () => {
    const view = listView([{ propertyId: 'tags', op: 'contains', value: 'home' }]);
    expect(pagesForView(list, [tags], view).map((p) => p.id)).toEqual(['new', 'old']);
    expect(pagesForView(list, [tags], listView()).map((p) => p.id)).toEqual([
      'other',
      'new',
      'old',
    ]);
    expect(pagesForView(list, [tags], listView(), 'récen').map((p) => p.id)).toEqual(['new']);
  });
  it('computes weeks starting on Monday', () => {
    expect(weekOf('2026-12-02')).toEqual([
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
    ]);
    expect(shiftDay('2026-12-30', 7)).toBe('2027-01-06');
  });
});

describe('withoutRemoved', () => {
  const pages = [
    { id: 'a', parentId: null },
    { id: 'b', parentId: 'a' },
    { id: 'c', parentId: 'b' },
    { id: 'd', parentId: null },
  ];

  it('hides removed pages and their sub-pages', () => {
    expect(withoutRemoved(pages, new Set(['b'])).map((p) => p.id)).toEqual(['a', 'd']);
    expect(withoutRemoved(pages, new Set(['a'])).map((p) => p.id)).toEqual(['d']);
  });

  it('keeps everything when nothing was removed', () => {
    expect(withoutRemoved(pages, new Set())).toBe(pages);
  });
});

describe('isPageId', () => {
  it('accepts page ids only (a link into the app may carry anything)', () => {
    expect(isPageId('01a25c75-6c87-770a-aff3-411b6faf6df9')).toBe(true);
    expect(isPageId('../workspaces/01a25c75-6c87-770a-aff3-411b6faf6df9')).toBe(false);
    expect(isPageId('01a25c75-6c87-770a-aff3-411b6faf6df9?fresh=1')).toBe(false);
    expect(isPageId(undefined)).toBe(false);
    expect(isPageId(['01a25c75-6c87-770a-aff3-411b6faf6df9'])).toBe(false);
  });
});
