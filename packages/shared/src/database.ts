// Pure database helpers shared by the server (validation, CSV) and the clients (views).
import {
  TITLE_PROPERTY,
  type DbFilter,
  type DbProperty,
  type DbRow,
  type DbSelectOption,
  type DbValue,
  type DbValues,
  type DbView,
} from './schemas/databases';

/** Short random id for properties, options and views. */
export function shortId(): string {
  return Math.random().toString(36).slice(2, 10).padEnd(8, '0');
}

/** Property types computed from the row itself (not stored in values). */
export const COMPUTED_TYPES = new Set(['created_time', 'updated_time']);

const DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;

/**
 * Checks values sent by a client against the database properties. Returns the values to merge
 * (null = clear) or the list of problems.
 */
export function sanitizeValues(
  properties: readonly DbProperty[],
  values: DbValues,
): { values: DbValues; errors: string[] } {
  const byId = new Map(properties.map((p) => [p.id, p]));
  const out: DbValues = {};
  const errors: string[] = [];
  for (const [id, raw] of Object.entries(values)) {
    const prop = byId.get(id);
    if (!prop) {
      errors.push(`Propriété inconnue : ${id}`);
      continue;
    }
    if (COMPUTED_TYPES.has(prop.type)) {
      errors.push(`« ${prop.name} » est calculée automatiquement`);
      continue;
    }
    if (raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0)) {
      out[id] = null;
      continue;
    }
    const optionIds = new Set((prop.options ?? []).map((o) => o.id));
    const fail = () => errors.push(`Valeur invalide pour « ${prop.name} »`);
    switch (prop.type) {
      case 'url':
        // Shown as a link: never an address that runs code when it is opened.
        if (typeof raw === 'string' && !/^\s*(javascript|data|vbscript):/i.test(raw)) out[id] = raw;
        else fail();
        break;
      case 'text':
      case 'email':
      case 'person':
        if (typeof raw === 'string') out[id] = raw;
        else fail();
        break;
      case 'number':
        if (typeof raw === 'number' && Number.isFinite(raw)) out[id] = raw;
        else fail();
        break;
      case 'checkbox':
        if (typeof raw === 'boolean') out[id] = raw;
        else fail();
        break;
      case 'date':
        if (typeof raw === 'string' && DATE_RE.test(raw)) out[id] = raw;
        else fail();
        break;
      case 'select':
        if (typeof raw === 'string' && optionIds.has(raw)) out[id] = raw;
        else fail();
        break;
      case 'multi_select':
        if (Array.isArray(raw) && raw.every((v) => optionIds.has(v))) out[id] = [...new Set(raw)];
        else fail();
        break;
    }
  }
  return { values: out, errors };
}

/** Raw value of a property in a row (title and computed properties included). */
export function cellValue(row: DbRow, propertyId: string, prop?: DbProperty): DbValue {
  if (propertyId === TITLE_PROPERTY) return row.title;
  if (prop?.type === 'created_time') return row.createdAt;
  if (prop?.type === 'updated_time') return row.updatedAt;
  return row.values[propertyId] ?? null;
}

export const isEmptyValue = (v: DbValue) =>
  v === null || v === '' || (Array.isArray(v) && v.length === 0);

const optionName = (prop: DbProperty | undefined, id: string) =>
  prop?.options?.find((o) => o.id === id)?.name ?? '';

/** Plain text of a value (search, CSV export, text filters). */
export function valueToText(prop: DbProperty | undefined, value: DbValue): string {
  if (value === null) return '';
  if (prop?.type === 'select' && typeof value === 'string') return optionName(prop, value);
  if (Array.isArray(value)) return value.map((v) => optionName(prop, v) || v).join(', ');
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** Day part (YYYY-MM-DD) of a date or ISO timestamp, in local time for timestamps. */
export function dayOf(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(value)) return value.slice(0, 10);
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value.slice(0, 10);
  return toDay(d);
}

export const toDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function matchesFilter(row: DbRow, prop: DbProperty | undefined, filter: DbFilter): boolean {
  const value = cellValue(row, filter.propertyId, prop);
  const target = filter.value ?? null;
  if (filter.op === 'is_empty') return isEmptyValue(value);
  if (filter.op === 'is_not_empty') return !isEmptyValue(value);
  // An incomplete filter (no value yet) does not hide anything.
  if (target === null || target === '') return true;
  const type = filter.propertyId === TITLE_PROPERTY ? 'text' : (prop?.type ?? 'text');

  if (type === 'checkbox') {
    const checked = value === true;
    const want = target === true || target === 'true';
    return filter.op === 'not_equals' ? checked !== want : checked === want;
  }
  if (type === 'number') {
    if (typeof value !== 'number') return filter.op === 'not_equals';
    const n = Number(target);
    switch (filter.op) {
      case 'equals':
        return value === n;
      case 'not_equals':
        return value !== n;
      case 'gt':
        return value > n;
      case 'lt':
        return value < n;
      case 'gte':
        return value >= n;
      case 'lte':
        return value <= n;
      default:
        return true;
    }
  }
  if (type === 'date' || type === 'created_time' || type === 'updated_time') {
    if (typeof value !== 'string' || !value) return filter.op === 'not_equals';
    const day = dayOf(value);
    const want = String(target).slice(0, 10);
    switch (filter.op) {
      case 'equals':
        return day === want;
      case 'not_equals':
        return day !== want;
      case 'gt':
        return day > want;
      case 'lt':
        return day < want;
      case 'gte':
        return day >= want;
      case 'lte':
        return day <= want;
      default:
        return true;
    }
  }
  if (type === 'select' || type === 'person') {
    const eq = value === target;
    return filter.op === 'not_equals' || filter.op === 'not_contains' ? !eq : eq;
  }
  if (type === 'multi_select') {
    const has = Array.isArray(value) && value.includes(String(target));
    return filter.op === 'not_contains' || filter.op === 'not_equals' ? !has : has;
  }
  // Text-like: case- and accent-insensitive.
  const text = fold(valueToText(prop, value));
  const needle = fold(String(target));
  switch (filter.op) {
    case 'contains':
      return text.includes(needle);
    case 'not_contains':
      return !text.includes(needle);
    case 'equals':
      return text === needle;
    case 'not_equals':
      return text !== needle;
    default:
      return true;
  }
}

const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });

function compareValues(
  prop: DbProperty | undefined,
  a: DbValue,
  b: DbValue,
  isTitle: boolean,
): number {
  if (isTitle) return collator.compare(String(a ?? ''), String(b ?? ''));
  const index = (id: unknown) => prop?.options?.findIndex((o) => o.id === id) ?? -1;
  switch (prop?.type) {
    case 'number':
      return (a as number) - (b as number);
    case 'checkbox':
      return Number(a === true) - Number(b === true);
    case 'select':
      return index(a) - index(b);
    case 'multi_select':
      return index((a as string[])[0]) - index((b as string[])[0]);
    case 'date':
    case 'created_time':
    case 'updated_time':
      return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
    default:
      return collator.compare(valueToText(prop, a), valueToText(prop, b));
  }
}

/** Rows of a view: filtered (AND), then sorted (empty values last), else in manual order. */
export function applyView(
  rows: readonly DbRow[],
  properties: readonly DbProperty[],
  view: DbView,
): DbRow[] {
  const byId = new Map(properties.map((p) => [p.id, p]));
  const known = (id: string) => id === TITLE_PROPERTY || byId.has(id);
  const filters = view.filters.filter((f) => known(f.propertyId));
  const sorts = view.sorts.filter((s) => known(s.propertyId));
  const result = rows.filter((row) =>
    filters.every((f) => matchesFilter(row, byId.get(f.propertyId), f)),
  );
  return result.sort((x, y) => {
    for (const s of sorts) {
      const prop = byId.get(s.propertyId);
      const a = cellValue(x, s.propertyId, prop);
      const b = cellValue(y, s.propertyId, prop);
      const ea = isEmptyValue(a);
      const eb = isEmptyValue(b);
      if (ea || eb) {
        if (ea && eb) continue;
        return ea ? 1 : -1;
      }
      const c = compareValues(prop, a, b, s.propertyId === TITLE_PROPERTY);
      if (c !== 0) return s.direction === 'asc' ? c : -c;
    }
    return x.position < y.position ? -1 : x.position > y.position ? 1 : 0;
  });
}

export interface BoardColumn {
  option: DbSelectOption | null;
  rows: DbRow[];
}

/** Board columns: one per option of the select property, plus "no value" first. */
export function groupRows(rows: readonly DbRow[], prop: DbProperty): BoardColumn[] {
  const columns: BoardColumn[] = [
    { option: null, rows: [] },
    ...(prop.options ?? []).map((option) => ({ option, rows: [] as DbRow[] })),
  ];
  const byOption = new Map(columns.map((c) => [c.option?.id ?? null, c]));
  for (const row of rows) {
    const v = row.values[prop.id];
    (byOption.get(typeof v === 'string' ? v : null) ?? columns[0]!).rows.push(row);
  }
  return columns;
}

/** Weeks (Monday first) covering the month, as YYYY-MM-DD strings. */
export function monthGrid(year: number, month: number): string[][] {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - ((first.getDay() + 6) % 7));
  const weeks: string[][] = [];
  const d = new Date(start);
  do {
    const week: string[] = [];
    for (let i = 0; i < 7; i++) {
      week.push(toDay(d));
      d.setDate(d.getDate() + 1);
    }
    weeks.push(week);
  } while (d.getMonth() === month);
  return weeks;
}

/** Rows placed on days by a date property. */
export function rowsByDay(rows: readonly DbRow[], prop: DbProperty): Map<string, DbRow[]> {
  const map = new Map<string, DbRow[]>();
  for (const row of rows) {
    const v = cellValue(row, prop.id, prop);
    if (typeof v !== 'string' || !v) continue;
    const day = dayOf(v);
    map.set(day, [...(map.get(day) ?? []), row]);
  }
  return map;
}

// ---------------------------------------------------------------------------------------- CSV

/** RFC 4180 parser (quotes, doubled quotes, CRLF, BOM). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

/**
 * A spreadsheet runs a cell starting with = + - @ as a formula: such text is written after an
 * apostrophe (shown as text by spreadsheets, removed again by `csvText` on import). Numbers keep
 * their sign.
 */
const FORMULA = /^[=+\-@\t\r]/;
const NUMBER = /^[+-]?\d+([.,]\d+)?$/;
const asText = (field: string) =>
  FORMULA.test(field) && !NUMBER.test(field) ? `'${field}` : field;
/** Text of a cell written by `toCsv` (without the apostrophe that neutralizes formulas). */
export const csvText = (field: string) => field.replace(/^'(?=[=+\-@\t\r])/, '');

export function toCsv(rows: readonly (readonly string[])[]): string {
  const esc = (raw: string) => {
    const f = asText(raw);
    return /[",\r\n]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f;
  };
  return `\uFEFF${rows.map((r) => r.map(esc).join(',')).join('\r\n')}\r\n`;
}

const COLORS = [
  'blue',
  'green',
  'orange',
  'purple',
  'pink',
  'yellow',
  'red',
  'brown',
  'gray',
] as const;

/** Guesses a property from the values of a CSV column (Notion export). */
export function inferProperty(name: string, values: readonly string[], id = shortId()): DbProperty {
  const filled = values.map((v) => v.trim()).filter(Boolean);
  const all = (re: RegExp) => filled.length > 0 && filled.every((v) => re.test(v));
  if (all(/^(yes|no|oui|non|true|false)$/i)) return { id, name, type: 'checkbox' };
  if (all(/^-?\d+([.,]\d+)?$/)) return { id, name, type: 'number' };
  if (filled.length > 0 && filled.every((v) => parseLooseDate(v) !== null))
    return { id, name, type: 'date' };
  if (all(/^https?:\/\/\S+$/)) return { id, name, type: 'url' };
  if (all(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)) return { id, name, type: 'email' };
  const split = filled.flatMap((v) => v.split(/,\s*/));
  const distinct = [...new Set(split)];
  const multi = filled.some((v) => v.includes(','));
  if (
    // Repeated values among a few distinct ones: a list of choices.
    distinct.length < split.length &&
    distinct.length <= Math.max(3, Math.ceil(filled.length / 2)) &&
    distinct.length <= 30
  ) {
    return {
      id,
      name,
      type: multi ? 'multi_select' : 'select',
      options: distinct.map((n, i) => ({
        id: shortId(),
        name: n.slice(0, 100),
        color: COLORS[i % COLORS.length]!,
      })),
    };
  }
  return { id, name, type: 'text' };
}

const MONTHS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

/** YYYY-MM-DD from "2024-03-05", "March 5, 2024" (Notion), "05/03/2024" (day first). */
export function parseLooseDate(input: string): string | null {
  const v = input.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^([A-Za-z]+) (\d{1,2}), (\d{4})/.exec(v);
  if (m && MONTHS[m[1]!.toLowerCase()]) {
    return `${m[3]}-${String(MONTHS[m[1]!.toLowerCase()]).padStart(2, '0')}-${m[2]!.padStart(2, '0')}`;
  }
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  return null;
}

/** Converts a CSV cell to the value of an inferred property. */
export function csvCellToValue(prop: DbProperty, cell: string): DbValue {
  const v = cell.trim();
  if (!v) return null;
  switch (prop.type) {
    case 'checkbox':
      return /^(yes|oui|true)$/i.test(v);
    case 'number':
      return Number(v.replace(',', '.'));
    case 'date':
      return parseLooseDate(v);
    case 'select':
      return prop.options?.find((o) => o.name === v)?.id ?? null;
    case 'multi_select':
      return v
        .split(/,\s*/)
        .map((n) => prop.options?.find((o) => o.name === n)?.id)
        .filter((x): x is string => Boolean(x));
    default:
      return v;
  }
}
