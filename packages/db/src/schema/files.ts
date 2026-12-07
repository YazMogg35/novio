import { bigint, index, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth';
import { createdAt, id } from './types';
import { workspaces } from './workspaces';

export const storageDriverEnum = pgEnum('storage_driver', ['local', 's3']);

export const files = pgTable(
  'files',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Not a FK to avoid a cycle with pages.cover_file_id; cleaned up with the page. */
    pageId: uuid('page_id'),
    uploaderId: uuid('uploader_id').references(() => users.id, { onDelete: 'set null' }),
    storage: storageDriverEnum('storage').notNull(),
    storageKey: text('storage_key').notNull(),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('files_workspace').on(t.workspaceId), index('files_page').on(t.pageId)],
);
