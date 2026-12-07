import { jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import { updatedAt } from './types';

export const instanceSettings = pgTable('instance_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: updatedAt(),
});
