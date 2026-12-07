import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
import { pages } from './pages';
import { bytea, createdAt, id, updatedAt } from './types';
import { workspaces } from './workspaces';

/** pgvector column without fixed dimensions (the embedding model is configurable). */
export const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'vector',
  toDriver: (value) => `[${value.join(',')}]`,
  fromDriver: (value) => (value as string).slice(1, -1).split(',').map(Number),
});

/** AI providers configured by administrators. API keys are encrypted (AES-256-GCM). */
export const aiProviders = pgTable('ai_providers', {
  id: id(),
  name: text('name').notNull(),
  /** 'openai' (OpenAI-compatible: OpenAI, Mistral, OpenRouter, Ollama, LM Studio…) | 'anthropic' */
  kind: text('kind').notNull(),
  baseUrl: text('base_url'),
  apiKeyEnc: bytea('api_key_enc'),
  enabled: boolean('enabled').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** One row per AI call: tokens and estimated cost, for the usage log and quotas. */
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: id(),
    /** Null for background work (indexing). */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    providerId: uuid('provider_id').references(() => aiProviders.id, { onDelete: 'set null' }),
    model: text('model').notNull(),
    feature: text('feature').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    costEstimate: numeric('cost_estimate', { precision: 12, scale: 6 }).notNull().default('0'),
    createdAt: createdAt(),
  },
  (t) => [index('ai_usage_user_time').on(t.userId, t.createdAt)],
);

/** Text chunks of pages with their embedding ("Ask my notes"). */
export const pageChunks = pgTable(
  'page_chunks',
  {
    id: id(),
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    chunkIndex: integer('chunk_index').notNull(),
    text: text('text').notNull(),
    contentHash: text('content_hash').notNull(),
    /** Embedding model that produced `embedding` (chunks of another model are ignored and replaced). */
    model: text('model').notNull(),
    embedding: vector('embedding').notNull(),
    indexedAt: timestamp('indexed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('page_chunks_page').on(t.pageId),
    index('page_chunks_workspace_model').on(t.workspaceId, t.model),
  ],
);

/** Conversations of "Demander à mes notes", private to their author. */
export const aiConversations = pgTable(
  'ai_conversations',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('ai_conversations_user_workspace').on(t.userId, t.workspaceId, t.updatedAt)],
);

/** Cited page of an answer, as it was when the answer was given (refreshed when read back). */
export interface AiMessageSource {
  n: number;
  pageId: string;
  title: string;
  icon: string | null;
}

export const aiMessages = pgTable(
  'ai_messages',
  {
    id: id(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => aiConversations.id, { onDelete: 'cascade' }),
    role: text('role').$type<'user' | 'assistant'>().notNull(),
    content: text('content').notNull(),
    sources: jsonb('sources').$type<AiMessageSource[]>(),
    error: text('error'),
    createdAt: createdAt(),
  },
  (t) => [index('ai_messages_conversation').on(t.conversationId, t.createdAt)],
);
