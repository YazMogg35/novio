import { z } from 'zod';
import { dbProperty, dbRowSchema, dbValue, dbView } from './databases';
import { pageKind } from './pages';
import { idSchema, isoDate } from './common';

export const versionSummarySchema = z.object({
  id: idSchema,
  title: z.string(),
  /** 'auto' (periodic snapshot) or 'restore' (state saved right before a restore). */
  reason: z.string(),
  author: z.object({ id: idSchema, name: z.string() }).nullable(),
  preview: z.string(),
  createdAt: isoDate,
});
export type VersionSummary = z.infer<typeof versionSummarySchema>;

export const versionDetailSchema = versionSummarySchema.extend({
  /** Full Yjs state (base64) of the page at that time. */
  ydoc: z.string(),
});
export type VersionDetail = z.infer<typeof versionDetailSchema>;

export const versionParams = z.object({ id: idSchema, versionId: idSchema });

// ------------------------------------------------------------------ public links

export const publicLinkSchema = z.object({
  enabled: z.boolean(),
  url: z.string().nullable(),
  includeSubpages: z.boolean(),
});
export type PublicLink = z.infer<typeof publicLinkSchema>;

export const publicLinkBody = z.object({ includeSubpages: z.boolean().default(true) });

const pageRef = z.object({
  id: idSchema,
  title: z.string(),
  icon: z.string().nullable(),
  kind: pageKind.optional(),
});

export const publicPageSchema = z.object({
  rootId: idSchema,
  page: pageRef.extend({
    coverUrl: z.string().nullable(),
    coverOffset: z.number(),
    fullWidth: z.boolean(),
    width: z.enum(['normal', 'wide', 'full']).nullable(),
    updatedAt: isoDate,
  }),
  /** Yjs state (base64) without comment threads; null for an empty page. */
  ydoc: z.string().nullable(),
  /** Path from the shared root to this page. */
  breadcrumb: z.array(pageRef),
  /** Direct sub-pages (only when sub-pages are shared). */
  children: z.array(pageRef),
  /** Pages of the shared tree (to turn page links into public links). */
  sharedPageIds: z.array(idSchema),
  /** Published database: properties, first view and shared rows ("person" properties omitted). */
  database: z
    .object({
      properties: z.array(dbProperty),
      view: dbView.nullable(),
      rows: z.array(dbRowSchema),
    })
    .nullable()
    .optional(),
  /** Published database row: its properties and values. */
  row: z
    .object({ properties: z.array(dbProperty), values: z.record(z.string(), dbValue) })
    .nullable()
    .optional(),
});
export type PublicPage = z.infer<typeof publicPageSchema>;

export const publicParams = z.object({ token: z.string().min(16).max(64) });
export const publicPageQuery = z.object({ pageId: idSchema.optional() });
export const publicFileParams = publicParams.extend({ fileId: idSchema });
