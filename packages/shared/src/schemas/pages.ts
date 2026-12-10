import { z } from 'zod';
import { idSchema, isoDate } from './common';
import { dbValue } from './databases';

export const pageVisibility = z.enum(['private', 'workspace']);
export type PageVisibility = z.infer<typeof pageVisibility>;

export const pageKind = z.enum(['page', 'database', 'db_row', 'folder', 'whiteboard']);
/** Width of a page: standard (reading), wide, or the whole screen. */
export const pageWidth = z.enum(['normal', 'wide', 'full']);
export type PageWidth = z.infer<typeof pageWidth>;
/** Order of the sub-pages: by position (drag and drop) or alphabetical. */
export const childrenOrder = z.enum(['manual', 'title']);
export type ChildrenOrder = z.infer<typeof childrenOrder>;
export type PageKind = z.infer<typeof pageKind>;

export const pageSummarySchema = z.object({
  id: idSchema,
  workspaceId: idSchema,
  parentId: idSchema.nullable(),
  position: z.string(),
  kind: pageKind,
  title: z.string(),
  icon: z.string().nullable(),
  visibility: pageVisibility,
  /** Owner of a private page (null for shared pages). */
  ownerId: idSchema.nullable(),
  isTemplate: z.boolean(),
  locked: z.boolean(),
  childrenOrder,
  /** Values of the workspace page properties (tags…), or of the database properties for a row. */
  values: z.record(z.string(), dbValue),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type PageSummary = z.infer<typeof pageSummarySchema>;

export const pageSchema = pageSummarySchema.extend({
  coverFileId: idSchema.nullable(),
  coverOffset: z.number(),
  /** Same as `width === 'full'` (clients from before the three widths). */
  fullWidth: z.boolean(),
  /** Null: the reader's default width (Settings › Editor). */
  width: pageWidth.nullable(),
  createdBy: idSchema,
  lastEditedBy: idSchema.nullable(),
  createdAt: isoDate,
  deletedAt: isoDate.nullable(),
  isFavorite: z.boolean(),
  /** Free-form properties (YAML frontmatter of imported Markdown). */
  properties: z.record(z.string(), z.unknown()).nullable(),
  /** Effective access of the caller (a locked page is still reported as "edit" if they may unlock it). */
  access: z.enum(['read', 'edit']),
  breadcrumb: z.array(z.object({ id: idSchema, title: z.string(), icon: z.string().nullable() })),
});
export type Page = z.infer<typeof pageSchema>;

export const trashedPageSchema = pageSummarySchema.extend({ deletedAt: isoDate });
export type TrashedPage = z.infer<typeof trashedPageSchema>;

const title = z.string().max(500);
const icon = z.string().max(64).nullable();

export const createPageBody = z.object({
  parentId: idSchema.nullable().optional(),
  /** "database": table / board / calendar; "folder": container; "whiteboard": drawing canvas. */
  kind: z.enum(['page', 'database', 'folder', 'whiteboard']).optional(),
  title: title.optional(),
  icon: icon.optional(),
  visibility: pageVisibility.optional(),
  /** Initial content in Markdown (e.g. text shared from another app). */
  markdown: z.string().max(200_000).optional(),
});
export type CreatePageBody = z.infer<typeof createPageBody>;

export const updatePageBody = z
  .object({
    title,
    icon,
    coverFileId: idSchema.nullable(),
    coverOffset: z.number().min(0).max(100),
    fullWidth: z.boolean(),
    width: pageWidth.nullable(),
    locked: z.boolean(),
    isTemplate: z.boolean(),
    childrenOrder,
  })
  .partial();
export type UpdatePageBody = z.infer<typeof updatePageBody>;

export const movePageBody = z.object({
  parentId: idSchema.nullable(),
  /** Sibling the page is placed after (null = first position). Omitted = last position. */
  afterId: idSchema.nullable().optional(),
  /** Required when moving to the root level to pick the Private / Shared section. */
  visibility: pageVisibility.optional(),
});
export type MovePageBody = z.infer<typeof movePageBody>;

export const favoriteSchema = pageSummarySchema.extend({ favoritePosition: z.string() });
export type Favorite = z.infer<typeof favoriteSchema>;

export const instantiateTemplateBody = z.object({
  parentId: idSchema.nullable().optional(),
  visibility: pageVisibility.optional(),
});
export type InstantiateTemplateBody = z.infer<typeof instantiateTemplateBody>;

export const pagePermissionRole = z.enum(['read', 'edit']);
export type PagePermissionRole = z.infer<typeof pagePermissionRole>;

export const pagePermissionSchema = z.object({
  userId: idSchema,
  name: z.string(),
  email: z.string(),
  role: pagePermissionRole,
  /** True when access comes from a parent page (managed there). */
  inherited: z.boolean(),
  createdAt: isoDate,
});
export type PagePermission = z.infer<typeof pagePermissionSchema>;

export const sharePageBody = z.object({
  email: z.email().max(254),
  role: pagePermissionRole.default('read'),
});
export type SharePageBody = z.infer<typeof sharePageBody>;

export const shareResultSchema = z.object({
  /** "granted": existing account; "invited": an invitation link was created for a new account. */
  status: z.enum(['granted', 'invited']),
  inviteUrl: z.string().optional(),
  emailSent: z.boolean(),
});
export type ShareResult = z.infer<typeof shareResultSchema>;

export const updatePermissionBody = z.object({ role: pagePermissionRole });
export const permissionParams = z.object({ id: idSchema, userId: idSchema });

export const backlinkSchema = z.object({
  id: idSchema,
  title: z.string(),
  icon: z.string().nullable(),
});
export type Backlink = z.infer<typeof backlinkSchema>;

// ---------------------------------------------------------------------------------- journal

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ')
  // A day of the calendar (not 2026-02-31), in a range every database accepts.
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return (
      !Number.isNaN(date.getTime()) &&
      date.toISOString().slice(0, 10) === value &&
      value >= '1900-01-01'
    );
  }, 'Date inexistante');

export const journalQuery = z.object({ from: day, to: day });
export const journalDayParams = z.object({ workspaceId: idSchema, date: day });
export const journalEntrySchema = z.object({ date: day, pageId: idSchema });
export type JournalEntry = z.infer<typeof journalEntrySchema>;
export const journalListSchema = z.object({
  entries: z.array(journalEntrySchema),
  /** The user's "Journal" folder (null until the first entry). */
  folderId: idSchema.nullable(),
});
export type JournalList = z.infer<typeof journalListSchema>;
export const createJournalBody = z.object({
  /** Title in the user's language, e.g. "Mercredi 2 décembre 2026". */
  title: z.string().trim().min(1).max(200),
  /** Template whose content is copied into the new entry. */
  templateId: idSchema.nullable().optional(),
});
export type CreateJournalBody = z.infer<typeof createJournalBody>;

/** Content of a page as Markdown (links to other pages: `novio:page/<id>`). */
export const pageMarkdownSchema = z.object({
  id: idSchema,
  title: z.string(),
  kind: pageKind,
  markdown: z.string(),
  updatedAt: isoDate,
});
export type PageMarkdown = z.infer<typeof pageMarkdownSchema>;

export const appendMarkdownBody = z.object({ markdown: z.string().trim().min(1).max(200_000) });

/** Tabs of the library ("Toutes les pages"); `children` lists the sub-pages of `parentId`. */
export const libraryView = z.enum([
  'team',
  'recent',
  'favorites',
  'shared',
  'private',
  'meetings',
  'children',
]);
export type LibraryView = z.infer<typeof libraryView>;

export const libraryQuery = z.object({
  view: libraryView,
  parentId: idSchema.optional(),
});

/** One page of the library, with where it lives and who created it. */
export const libraryRowSchema = z.object({
  id: idSchema,
  title: z.string(),
  icon: z.string().nullable(),
  kind: pageKind,
  parentId: idSchema.nullable(),
  createdBy: z.object({ id: idSchema, name: z.string() }).nullable(),
  /** Parent page, or the section at the root of the workspace (shared / private). */
  location: z.object({
    type: z.enum(['workspace', 'private', 'page']),
    pageId: idSchema.nullable(),
    title: z.string(),
    icon: z.string().nullable(),
    kind: pageKind.nullable(),
  }),
  /** Visible sub-pages (database rows excluded: they are listed by their database). */
  childCount: z.number().int(),
  createdAt: isoDate,
  updatedAt: isoDate,
  /** Last time the user opened the page. */
  visitedAt: isoDate.nullable(),
  /** "shared" tab only: how the page is shared (public link, people invited on it). */
  sharing: z
    .object({
      publicLink: z.boolean(),
      people: z.array(z.object({ id: idSchema, name: z.string() })),
    })
    .nullable(),
});
export type LibraryRow = z.infer<typeof libraryRowSchema>;
