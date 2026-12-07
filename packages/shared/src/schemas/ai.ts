import { z } from 'zod';
import { idSchema, isoDate } from './common';

export const aiProviderKind = z.enum(['openai', 'anthropic']);
export const aiFeature = z.enum(['write', 'chat', 'embed', 'transcribe']);
export type AiFeature = z.infer<typeof aiFeature>;

export const aiProviderSchema = z.object({
  id: idSchema,
  name: z.string(),
  kind: aiProviderKind,
  baseUrl: z.string().nullable(),
  /** The key itself is never returned. */
  hasKey: z.boolean(),
  enabled: z.boolean(),
  createdAt: isoDate,
});
export type AiProvider = z.infer<typeof aiProviderSchema>;

export const aiProviderBody = z.object({
  name: z.string().trim().min(1).max(80),
  kind: aiProviderKind,
  baseUrl: z.url().max(500).nullable().optional(),
  /** Omitted = keep the current key; empty string = remove it. */
  apiKey: z.string().max(500).optional(),
  enabled: z.boolean().default(true),
});

export const aiFeatureConfig = z.object({
  providerId: idSchema,
  model: z.string().trim().min(1).max(200),
  /**
   * USD per million tokens, for cost estimates (defaults known for Claude models). For
   * transcription: USD per minute of audio.
   */
  inputPrice: z.number().min(0).max(10_000).nullable().optional(),
  outputPrice: z.number().min(0).max(10_000).nullable().optional(),
});
export type AiFeatureConfig = z.infer<typeof aiFeatureConfig>;

export const aiSettingsSchema = z.object({
  enabled: z.boolean(),
  /**
   * "write" = editor actions, "chat" = assistant and meeting summaries, "embed" = semantic index,
   * "transcribe" = speech to text of recorded meetings (OpenAI-compatible audio API).
   */
  features: z.object({
    write: aiFeatureConfig.nullable(),
    chat: aiFeatureConfig.nullable(),
    embed: aiFeatureConfig.nullable(),
    transcribe: aiFeatureConfig.nullable().optional(),
  }),
  /** Tokens per user and per calendar month (0 = unlimited). */
  monthlyTokenLimit: z.number().int().min(0),
});
export type AiSettings = z.infer<typeof aiSettingsSchema>;

export const aiAdminSettingsSchema = aiSettingsSchema.extend({
  /** False when AI_ENABLED=false on the server: nothing can turn AI on. */
  allowedByServer: z.boolean(),
  index: z.object({ chunks: z.number().int(), pages: z.number().int() }),
});
export type AiAdminSettings = z.infer<typeof aiAdminSettingsSchema>;

export const aiStatusSchema = z.object({
  enabled: z.boolean(),
  write: z.boolean(),
  /** Questions on the whole workspace (needs embeddings). */
  ask: z.boolean(),
  /** Conversation in the side panel (about the open page; with `ask`, about all notes). */
  chat: z.boolean(),
  /** Meeting recordings can be transcribed. */
  transcribe: z.boolean(),
  /** Tokens used by the caller this month, and the limit (0 = unlimited). */
  usedTokens: z.number().int(),
  monthlyTokenLimit: z.number().int(),
});
export type AiStatus = z.infer<typeof aiStatusSchema>;

export const aiAction = z.enum([
  'improve',
  'fix',
  'shorter',
  'longer',
  'simplify',
  'translate',
  'tone',
  'summarize',
  'actions',
  'continue',
  'custom',
]);
export type AiAction = z.infer<typeof aiAction>;

export const aiGenerateBody = z.object({
  workspaceId: idSchema,
  pageId: idSchema.optional(),
  action: aiAction,
  /** Free instruction (custom action, or refinement of another one). */
  prompt: z.string().trim().max(4000).optional(),
  /** Selected text (Markdown). */
  selection: z.string().max(60_000).optional(),
  /** Text of the page around the cursor, for context. */
  context: z.string().max(60_000).optional(),
  language: z.string().trim().max(40).optional(),
  tone: z.string().trim().max(40).optional(),
});
export type AiGenerateBody = z.infer<typeof aiGenerateBody>;

export const aiChatMessage = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().max(20_000),
});
export type AiChatMessage = z.infer<typeof aiChatMessage>;

export const aiAskBody = z.object({
  workspaceId: idSchema,
  question: z.string().trim().min(2).max(2000),
  /** Previous messages of the conversation (side panel). */
  history: z.array(aiChatMessage).max(20).default([]),
  /** Page open next to the conversation: its content is given to the model. */
  pageId: idSchema.optional(),
  /**
   * Saved conversation ("Demander à mes notes" page): the question and the answer are stored,
   * and the history is read from the server. Without an id, a new conversation is created.
   */
  save: z.boolean().default(false),
  conversationId: idSchema.optional(),
});

export const aiSourceSchema = z.object({
  n: z.number().int(),
  pageId: idSchema,
  title: z.string(),
  icon: z.string().nullable(),
});
export type AiSource = z.infer<typeof aiSourceSchema>;

/** Events of the generation streams (Server-Sent Events, `data:` JSON lines). */
export type AiStreamEvent =
  | { type: 'conversation'; id: string; title: string }
  | { type: 'sources'; sources: AiSource[] }
  | { type: 'delta'; text: string }
  | { type: 'done'; inputTokens: number; outputTokens: number }
  | { type: 'error'; code: string; message: string };

export const aiUsageRowSchema = z.object({
  userId: idSchema.nullable(),
  name: z.string(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  cost: z.number(),
  calls: z.number().int(),
});
export const aiUsageReportSchema = z.object({
  month: z.string(),
  rows: z.array(aiUsageRowSchema),
  byFeature: z.array(
    z.object({
      feature: z.string(),
      inputTokens: z.number().int(),
      outputTokens: z.number().int(),
      cost: z.number(),
    }),
  ),
});
export type AiUsageReport = z.infer<typeof aiUsageReportSchema>;

export const aiTestResultSchema = z.object({ ok: z.boolean(), message: z.string() });

// ---------------------------------------------------------------------------------- meetings

export const meetingCreatedSchema = z.object({ pageId: idSchema, jobId: idSchema });
export type MeetingCreated = z.infer<typeof meetingCreatedSchema>;

export const aiConversationSummarySchema = z.object({
  id: idSchema,
  title: z.string(),
  updatedAt: isoDate,
});
export type AiConversationSummary = z.infer<typeof aiConversationSummarySchema>;

export const aiConversationMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  /** Cited pages still readable by the user (titles refreshed). */
  sources: z.array(aiSourceSchema),
  error: z.string().nullable(),
});

export const aiConversationSchema = aiConversationSummarySchema.extend({
  workspaceId: idSchema,
  messages: z.array(aiConversationMessageSchema),
});
export type AiConversation = z.infer<typeof aiConversationSchema>;

export const aiConversationsQuery = z.object({ workspaceId: idSchema });
export const renameAiConversationBody = z.object({ title: z.string().trim().min(1).max(200) });
