import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
import { files } from './files';
import { bytea, createdAt, id, positionText, tsvector, updatedAt } from './types';
import { workspaces } from './workspaces';

export const pageVisibilityEnum = pgEnum('page_visibility', ['private', 'workspace']);
export const pageKindEnum = pgEnum('page_kind', [
  'page',
  'database',
  'db_row',
  'folder',
  'whiteboard',
]);

export const pages = pgTable(
  'pages',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id').references((): AnyPgColumn => pages.id, { onDelete: 'cascade' }),
    /** Fractional index among siblings. */
    position: positionText('position').notNull(),
    kind: pageKindEnum('kind').notNull().default('page'),
    title: text('title').notNull().default(''),
    icon: text('icon'),
    coverFileId: uuid('cover_file_id').references((): AnyPgColumn => files.id, {
      onDelete: 'set null',
    }),
    coverOffset: real('cover_offset').notNull().default(50),
    fullWidth: boolean('full_width').notNull().default(false),
    /** Width of the page: standard, wide or full; null = the reader's own default. */
    width: text('width').$type<'normal' | 'wide' | 'full'>(),
    /** Template pages are listed apart and instantiated with POST /pages/:id/instantiate. */
    isTemplate: boolean('is_template').notNull().default(false),
    /** Locked pages are read-only for everyone until unlocked. */
    locked: boolean('locked').notNull().default(false),
    /** Order of the sub-pages: by position (drag and drop) or alphabetical (`title`). */
    childrenOrder: text('children_order').$type<'manual' | 'title'>().notNull().default('manual'),
    /** Free-form properties (e.g. YAML frontmatter of an imported Markdown file). */
    properties: jsonb('properties').$type<Record<string, unknown>>(),
    /** Values of a database row (kind = db_row), keyed by property id (see `databases`). */
    dbValues: jsonb('db_values').$type<Record<string, unknown>>(),
    /** Daily journal entry of `owner_id` for this day (journal pages are private). */
    journalDate: date('journal_date'),
    /** Page managed by the application, e.g. "journal" = the user's journal folder. */
    systemRole: text('system_role'),
    /**
     * Private pages are only visible to `owner_id`. Visibility and owner are inherited from the
     * parent so that a whole subtree is either shared with the workspace or private to one user.
     */
    visibility: pageVisibilityEnum('visibility').notNull().default('private'),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'cascade' }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    lastEditedBy: uuid('last_edited_by').references(() => users.id, { onDelete: 'set null' }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    deletedBy: uuid('deleted_by').references(() => users.id, { onDelete: 'set null' }),
    /** Maintained by triggers from the title (weight A) and page_contents.content_text (weight B). */
    searchVector: tsvector('search_vector'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('pages_tree')
      .on(t.workspaceId, t.parentId, t.position)
      .where(sql`deleted_at IS NULL`),
    index('pages_trash')
      .on(t.workspaceId, t.deletedAt)
      .where(sql`deleted_at IS NOT NULL`),
    index('pages_search').using('gin', t.searchVector),
    uniqueIndex('pages_journal_day')
      .on(t.workspaceId, t.ownerId, t.journalDate)
      .where(sql`journal_date IS NOT NULL AND deleted_at IS NULL`),
    uniqueIndex('pages_system_role')
      .on(t.workspaceId, t.ownerId, t.systemRole)
      .where(sql`system_role IS NOT NULL AND deleted_at IS NULL`),
  ],
);

/**
 * Source of truth for page content is the Yjs document (`ydoc`). `content_json` (BlockNote
 * blocks) and `content_text` are derived projections used for search, export and AI.
 */
export const pageContents = pgTable('page_contents', {
  pageId: uuid('page_id')
    .primaryKey()
    .references(() => pages.id, { onDelete: 'cascade' }),
  ydoc: bytea('ydoc'),
  contentJson: jsonb('content_json'),
  contentText: text('content_text').notNull().default(''),
  /** Files referenced by the document (images, attachments); NULL = not indexed yet. */
  fileIds: uuid('file_ids').array(),
  schemaVersion: integer('schema_version').notNull().default(1),
  updatedAt: updatedAt(),
});

export const pageFavorites = pgTable(
  'page_favorites',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    position: positionText('position').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.pageId] })],
);

/** Last time each user opened each page ("Récentes" of the library, "Dernière visite"). */
export const pageVisits = pgTable(
  'page_visits',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    visitedAt: timestamp('visited_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.pageId] }),
    index('page_visits_recent').on(t.userId, t.visitedAt),
  ],
);

export const pageLinks = pgTable(
  'page_links',
  {
    sourcePageId: uuid('source_page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    targetPageId: uuid('target_page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.sourcePageId, t.targetPageId] }),
    index('page_links_target').on(t.targetPageId),
  ],
);

export const pagePermissionRoleEnum = pgEnum('page_permission_role', ['read', 'edit']);

/** Explicit access to a page (and its sub-pages) for one user, e.g. a guest. See page_access(). */
export const pagePermissions = pgTable(
  'page_permissions',
  {
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: pagePermissionRoleEnum('role').notNull().default('read'),
    grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.pageId, t.userId] }),
    index('page_permissions_user').on(t.userId),
  ],
);

/** Users mentioned in a page who were already notified (avoids repeated notifications). */
export const pageMentions = pgTable(
  'page_mentions',
  {
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.userId] })],
);

export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    pageId: uuid('page_id').references(() => pages.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_user').on(t.userId, t.createdAt)],
);

/** Snapshots of a page (full Yjs state) for the version history. */
export const pageVersions = pgTable(
  'page_versions',
  {
    id: id(),
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    ydoc: bytea('ydoc').notNull(),
    title: text('title').notNull(),
    contentText: text('content_text').notNull().default(''),
    /** Files referenced by this version (kept by the orphan-file clean-up). */
    fileIds: uuid('file_ids').array().notNull().default([]),
    /** 'auto' (periodic), 'restore' (state saved right before a restore). */
    reason: text('reason').notNull().default('auto'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('page_versions_page').on(t.pageId, t.createdAt)],
);

/** Public read-only link to a page (and optionally its sub-pages). */
export const publicLinks = pgTable('public_links', {
  id: id(),
  pageId: uuid('page_id')
    .notNull()
    .unique()
    .references(() => pages.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  includeSubpages: boolean('include_subpages').notNull().default(true),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
});

/** Background jobs started by a user (Markdown import / export) with progress and report. */
export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    /** queued | running | done | failed */
    status: text('status').notNull().default('queued'),
    progress: integer('progress').notNull().default(0),
    total: integer('total').notNull().default(0),
    params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb('result').$type<Record<string, unknown>>(),
    error: text('error'),
    createdAt: createdAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('jobs_user').on(t.userId, t.createdAt)],
);

/** Schema and views of a database page (kind = database); its rows are its db_row children. */
export const databases = pgTable('databases', {
  pageId: uuid('page_id')
    .primaryKey()
    .references(() => pages.id, { onDelete: 'cascade' }),
  properties: jsonb('properties').$type<unknown[]>().notNull().default([]),
  views: jsonb('views').$type<unknown[]>().notNull().default([]),
  updatedAt: updatedAt(),
});
