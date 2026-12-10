import { describe, expect, it } from 'vitest';
import {
  applyView,
  csvCellToValue,
  groupRows,
  inferProperty,
  monthGrid,
  csvText,
  parseCsv,
  parseLooseDate,
  rowsByDay,
  sanitizeValues,
  toCsv,
} from './database';
import type { DbProperty, DbRow, DbView } from './schemas/databases';

const status: DbProperty = {
  id: 'status',
  name: 'Statut',
  type: 'select',
  options: [
    { id: 'todo', name: 'À faire', color: 'gray' },
    { id: 'doing', name: 'En cours', color: 'blue' },
    { id: 'done', name: 'Terminé', color: 'green' },
  ],
};
const tags: DbProperty = {
  id: 'tags',
  name: 'Étiquettes',
  type: 'multi_select',
  options: [
    { id: 'a', name: 'Urgent', color: 'red' },
    { id: 'b', name: 'Perso', color: 'pink' },
  ],
};
const props: DbProperty[] = [
  status,
  tags,
  { id: 'n', name: 'Estimation', type: 'number' },
  { id: 'due', name: 'Échéance', type: 'date' },
  { id: 'ok', name: 'Validé', type: 'checkbox' },
  { id: 'notes', name: 'Notes', type: 'text' },
  { id: 'created', name: 'Créé', type: 'created_time' },
];

const row = (id: string, title: string, values: DbRow['values'], position = id): DbRow => ({
  id,
  title,
  icon: null,
  position,
  values,
  createdBy: '00000000-0000-0000-0000-000000000000',
  lastEditedBy: null,
  createdAt: '2026-03-01T10:00:00.000Z',
  updatedAt: '2026-03-02T10:00:00.000Z',
});

const rows = [
  row('1', 'Écrire le plan', { status: 'doing', n: 3, due: '2026-03-10', tags: ['a'] }),
  row('2', 'appeler Paul', { status: 'todo', n: 1, due: '2026-03-05', ok: true }),
  row('3', 'Relire', { status: 'done', notes: 'Café crème' }),
  row('4', 'Sans statut', {}),
];

const view = (patch: Partial<DbView>): DbView => ({
  id: 'v',
  name: 'Vue',
  type: 'table',
  filters: [],
  sorts: [],
  hiddenProperties: [],
  ...patch,
});
const ids = (list: DbRow[]) => list.map((r) => r.id);

describe('sanitizeValues', () => {
  it('accepts valid values and clears empty ones', () => {
    const res = sanitizeValues(props, {
      status: 'done',
      tags: ['a', 'a'],
      n: 2.5,
      due: '2026-01-02',
      ok: false,
      notes: '',
    });
    expect(res.errors).toEqual([]);
    expect(res.values).toEqual({
      status: 'done',
      tags: ['a'],
      n: 2.5,
      due: '2026-01-02',
      ok: false,
      notes: null,
    });
  });
  it('refuses link values that would run code when opened', () => {
    const link = [{ id: 'site', name: 'Site', type: 'url' as const }];
    expect(sanitizeValues(link, { site: 'https://example.com' }).errors).toEqual([]);
    expect(sanitizeValues(link, { site: ' JavaScript:alert(1)' }).errors).toHaveLength(1);
  });
  it('rejects unknown properties, wrong types, unknown options and computed properties', () => {
    const res = sanitizeValues(props, {
      nope: 1,
      n: 'deux',
      status: 'zzz',
      due: 'demain',
      created: 'x',
      tags: ['zz'],
    });
    expect(res.errors).toHaveLength(6);
    expect(res.values).toEqual({});
  });
});

describe('applyView', () => {
  it('keeps the manual order without sorts', () => {
    expect(ids(applyView(rows, props, view({})))).toEqual(['1', '2', '3', '4']);
  });
  it('sorts by select option order, empty values last, in both directions', () => {
    expect(
      ids(applyView(rows, props, view({ sorts: [{ propertyId: 'status', direction: 'asc' }] }))),
    ).toEqual(['2', '1', '3', '4']);
    expect(
      ids(applyView(rows, props, view({ sorts: [{ propertyId: 'status', direction: 'desc' }] }))),
    ).toEqual(['3', '1', '2', '4']);
  });
  it('sorts titles with French collation', () => {
    expect(
      ids(applyView(rows, props, view({ sorts: [{ propertyId: 'title', direction: 'asc' }] }))),
    ).toEqual(['2', '1', '3', '4']);
  });
  it('filters text without case or accents, numbers, dates, selects and checkboxes', () => {
    const f = (filters: DbView['filters']) => ids(applyView(rows, props, view({ filters })));
    expect(f([{ propertyId: 'title', op: 'contains', value: 'ecrire' }])).toEqual(['1']);
    expect(f([{ propertyId: 'notes', op: 'contains', value: 'CAFE' }])).toEqual(['3']);
    expect(f([{ propertyId: 'n', op: 'gte', value: 2 }])).toEqual(['1']);
    expect(f([{ propertyId: 'due', op: 'lt', value: '2026-03-07' }])).toEqual(['2']);
    expect(f([{ propertyId: 'status', op: 'not_equals', value: 'done' }])).toEqual(['1', '2', '4']);
    expect(f([{ propertyId: 'tags', op: 'contains', value: 'a' }])).toEqual(['1']);
    expect(f([{ propertyId: 'ok', op: 'equals', value: true }])).toEqual(['2']);
    expect(f([{ propertyId: 'status', op: 'is_empty' }])).toEqual(['4']);
    expect(f([{ propertyId: 'created', op: 'equals', value: '2026-03-01' }])).toHaveLength(4);
    // Incomplete filters and deleted properties are ignored.
    expect(
      f([
        { propertyId: 'notes', op: 'contains', value: '' },
        { propertyId: 'gone', op: 'is_empty' },
      ]),
    ).toHaveLength(4);
  });
});

describe('board and calendar', () => {
  it('groups rows by option with a "no value" column first', () => {
    const cols = groupRows(rows, status);
    expect(cols.map((c) => [c.option?.id ?? null, ids(c.rows)])).toEqual([
      [null, ['4']],
      ['todo', ['2']],
      ['doing', ['1']],
      ['done', ['3']],
    ]);
  });
  it('builds month grids starting on Monday and places rows on days', () => {
    const grid = monthGrid(2026, 2); // March 2026 starts on a Sunday
    expect(grid[0]![0]).toBe('2026-02-23');
    expect(grid[0]![6]).toBe('2026-03-01');
    expect(grid.at(-1)![6]! >= '2026-03-31').toBe(true);
    const byDay = rowsByDay(rows, props[3]!);
    expect(ids(byDay.get('2026-03-10')!)).toEqual(['1']);
    expect(byDay.size).toBe(2);
  });
});

describe('CSV', () => {
  it('parses quotes, commas and line breaks, and round-trips', () => {
    const data = [
      ['Nom', 'Notes'],
      ['A, B', 'dit "bonjour"\nfin'],
      ['C', ''],
    ];
    expect(parseCsv(toCsv(data))).toEqual(data);
    expect(parseCsv('a,b\r\n1,2\r\n\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });
  it('writes text that looks like a formula so that spreadsheets do not run it', () => {
    const csv = toCsv([['=HYPERLINK("http://x","clic")', '-12,5', '+33 1 23 45', '@cmd', 'a=b']]);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""clic"")"`);
    // Numbers keep their sign; the apostrophe goes away again on import.
    expect(csv).toContain(`,"-12,5",'+33 1 23 45,'@cmd,a=b`);
    expect(parseCsv(csv)[0]!.map(csvText)).toEqual([
      '=HYPERLINK("http://x","clic")',
      '-12,5',
      '+33 1 23 45',
      '@cmd',
      'a=b',
    ]);
  });
  it('infers property types from Notion exports', () => {
    expect(inferProperty('Fait', ['Yes', 'No', '']).type).toBe('checkbox');
    expect(inferProperty('Prix', ['1', '2,5']).type).toBe('number');
    expect(inferProperty('Date', ['March 5, 2024', '2024-03-06']).type).toBe('date');
    expect(inferProperty('Lien', ['https://a.b']).type).toBe('url');
    const sel = inferProperty('Statut', ['Fait', 'À faire', 'Fait', 'Fait']);
    expect(sel.type).toBe('select');
    expect(csvCellToValue(sel, 'Fait')).toBe(sel.options![0]!.id);
    const multi = inferProperty('Tags', ['a, b', 'b', 'a']);
    expect(multi.type).toBe('multi_select');
    expect(csvCellToValue(multi, 'a, b')).toHaveLength(2);
    expect(inferProperty('Notes', ['un', 'deux', 'trois']).type).toBe('text');
  });
  it('parses loose dates', () => {
    expect(parseLooseDate('March 5, 2024 10:00 AM')).toBe('2024-03-05');
    expect(parseLooseDate('05/03/2024')).toBe('2024-03-05');
    expect(parseLooseDate('bientôt')).toBeNull();
  });
});
