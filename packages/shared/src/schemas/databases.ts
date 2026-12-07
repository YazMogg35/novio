import { z } from 'zod';
import { idSchema, isoDate } from './common';

/** Property ids are short stable strings; "title" is the built-in title column (the row's page title). */
export const TITLE_PROPERTY = 'title';
const propertyId = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-zA-Z0-9_-]+$/);

export const dbPropertyType = z.enum([
  'text',
  'number',
  'select',
  'multi_select',
  'date',
  'checkbox',
  'url',
  'email',
  'person',
  'created_time',
  'updated_time',
]);
export type DbPropertyType = z.infer<typeof dbPropertyType>;

export const dbColor = z.enum([
  'gray',
  'brown',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red',
]);
export type DbColor = z.infer<typeof dbColor>;

export const dbSelectOption = z.object({
  id: propertyId,
  name: z.string().trim().min(1).max(100),
  color: dbColor,
});
export type DbSelectOption = z.infer<typeof dbSelectOption>;

export const dbProperty = z.object({
  id: propertyId.refine((id) => id !== TITLE_PROPERTY, 'Identifiant réservé'),
  name: z.string().trim().min(1).max(100),
  type: dbPropertyType,
  /** Choices of select / multi_select properties. */
  options: z.array(dbSelectOption).max(200).optional(),
  numberFormat: z.enum(['number', 'percent', 'euro', 'dollar']).optional(),
});
export type DbProperty = z.infer<typeof dbProperty>;

export const dbFilterOp = z.enum([
  'contains',
  'not_contains',
  'equals',
  'not_equals',
  'is_empty',
  'is_not_empty',
  'gt',
  'lt',
  'gte',
  'lte',
]);
export type DbFilterOp = z.infer<typeof dbFilterOp>;

export const dbFilter = z.object({
  propertyId,
  op: dbFilterOp,
  value: z
    .union([z.string().max(500), z.number(), z.boolean()])
    .nullable()
    .optional(),
});
export type DbFilter = z.infer<typeof dbFilter>;

export const dbSort = z.object({ propertyId, direction: z.enum(['asc', 'desc']) });
export type DbSort = z.infer<typeof dbSort>;

export const dbViewType = z.enum(['table', 'board', 'calendar']);
export type DbViewType = z.infer<typeof dbViewType>;

export const dbView = z.object({
  id: propertyId,
  name: z.string().trim().min(1).max(100),
  type: dbViewType,
  /** All filters must match (AND). */
  filters: z.array(dbFilter).max(20).default([]),
  sorts: z.array(dbSort).max(5).default([]),
  /** Properties hidden in this view (the title is always shown). */
  hiddenProperties: z.array(propertyId).max(100).default([]),
  /** Board: select property whose options are the columns. */
  groupBy: propertyId.nullable().optional(),
  /** Calendar: date property placing the rows on days. */
  dateProperty: propertyId.nullable().optional(),
  /** Table: column widths in pixels. */
  columnWidths: z.record(z.string(), z.number().int().min(60).max(1000)).optional(),
});
export type DbView = z.infer<typeof dbView>;

/** Value of a property in a row: text, number, checkbox, option id(s), date (YYYY-MM-DD[THH:mm]), user id. */
export const dbValue = z.union([
  z.string().max(10_000),
  z.number(),
  z.boolean(),
  z.array(z.string().max(100)).max(100),
  z.null(),
]);
export type DbValue = z.infer<typeof dbValue>;
export type DbValues = Record<string, DbValue>;

export const databaseSchema = z.object({
  pageId: idSchema,
  properties: z.array(dbProperty),
  views: z.array(dbView),
  updatedAt: isoDate,
});
export type Database = z.infer<typeof databaseSchema>;

export const updateDatabaseBody = z.object({
  properties: z.array(dbProperty).max(100).optional(),
  views: z.array(dbView).min(1).max(50).optional(),
});
export type UpdateDatabaseBody = z.infer<typeof updateDatabaseBody>;

export const dbRowSchema = z.object({
  id: idSchema,
  title: z.string(),
  icon: z.string().nullable(),
  position: z.string(),
  values: z.record(z.string(), dbValue),
  createdBy: idSchema,
  lastEditedBy: idSchema.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type DbRow = z.infer<typeof dbRowSchema>;

export const createRowBody = z.object({
  title: z.string().max(500).optional(),
  values: z.record(z.string(), dbValue).optional(),
});
export type CreateRowBody = z.infer<typeof createRowBody>;

export const updateRowValuesBody = z.object({ values: z.record(z.string(), dbValue) });
export type UpdateRowValuesBody = z.infer<typeof updateRowValuesBody>;

// --------------------------------------------------------------- workspace page properties

/** Built-in property of every workspace: the tags (a multi-select whose options are the tags). */
export const TAGS_PROPERTY = 'tags';

export const pagePropertiesSchema = z.object({ properties: z.array(dbProperty) });
export type PageProperties = z.infer<typeof pagePropertiesSchema>;
export const updatePagePropertiesBody = z.object({ properties: z.array(dbProperty).max(100) });
export type UpdatePagePropertiesBody = z.infer<typeof updatePagePropertiesBody>;

export const collectionSchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  name: z.string(),
  view: dbView,
  createdBy: idSchema.nullable(),
  updatedAt: isoDate,
});
export type Collection = z.infer<typeof collectionSchema>;
export const createCollectionBody = z.object({
  name: z.string().trim().min(1).max(100),
  view: dbView,
});
export type CreateCollectionBody = z.infer<typeof createCollectionBody>;
export const updateCollectionBody = createCollectionBody.partial();
export type UpdateCollectionBody = z.infer<typeof updateCollectionBody>;
