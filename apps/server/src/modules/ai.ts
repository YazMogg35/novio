import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  aiConversations,
  aiMessages,
  aiProviders,
  aiUsage,
  pageChunks,
  pageContents,
  pages,
  users,
} from '@novio/db';
import {
  aiAdminSettingsSchema,
  aiAskBody,
  aiConversationSchema,
  aiConversationsQuery,
  aiConversationSummarySchema,
  aiGenerateBody,
  aiProviderBody,
  aiProviderSchema,
  aiSettingsSchema,
  aiStatusSchema,
  aiTestResultSchema,
  aiUsageReportSchema,
  errorResponse,
  idParams,
  renameAiConversationBody,
  type AiSource,
  type AiStreamEvent,
} from '@novio/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { silence } from '../ai/audio';
import { scheduleFullIndex } from '../ai/jobs';
import { buildAskPrompt, buildWriterPrompt, ASK_SYSTEM } from '../ai/prompts';
import { retrieve } from '../ai/rag';
import {
  AiProviderError,
  createProvider,
  type AiProvider,
  type ChatMessage,
} from '../ai/providers';
import {
  assertQuota,
  getAiSettings,
  providerErrorToApp,
  recordUsage,
  requireFeature,
  resolveFeature,
  saveAiSettings,
  tokensUsedThisMonth,
  type ResolvedFeature,
} from '../ai/settings';
import type { AppContext } from '../context';
import { badRequest, notFound } from '../lib/errors';
import { flushPages } from '../lib/events';
import { noContent } from '../lib/schemas';
import { requireAuth } from '../plugins/auth';
import { loadPage, visibleTo } from './pages/service';
import { getMemberRole } from './workspaces/service';

const toProviderDto = (p: typeof aiProviders.$inferSelect) => ({
  id: p.id,
  name: p.name,
  kind: p.kind === 'anthropic' ? ('anthropic' as const) : ('openai' as const),
  baseUrl: p.baseUrl,
  hasKey: p.apiKeyEnc !== null,
  enabled: p.enabled,
  createdAt: p.createdAt.toISOString(),
});

/** Opens a Server-Sent Events response; the request is aborted when the client goes away. */
function openStream(req: FastifyRequest, reply: FastifyReply) {
  const controller = new AbortController();
  reply.hijack();
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  req.raw.on('close', () => controller.abort());
  return {
    signal: controller.signal,
    send: (event: AiStreamEvent) => {
      if (!reply.raw.writableEnded) reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    },
    end: () => reply.raw.end(),
  };
}

/** A conversation of this user (null when it does not exist or belongs to someone else). */
async function findConversation(ctx: AppContext, id: string, userId: string) {
  const [row] = await ctx.db
    .select()
    .from(aiConversations)
    .where(and(eq(aiConversations.id, id), eq(aiConversations.userId, userId)));
  return row ?? null;
}

/** Streams a generation to the client and records its usage (estimated if interrupted). */
async function streamGeneration(
  ctx: AppContext,
  stream: ReturnType<typeof openStream>,
  feature: ResolvedFeature,
  system: string,
  messages: ChatMessage[],
  usage: { userId: string; workspaceId: string; feature: string },
): Promise<{ text: string; error: string | null }> {
  let inputTokens = 0;
  let outputTokens = 0;
  let produced = '';
  let failure: string | null = null;
  let model: string | undefined;
  try {
    for await (const event of feature.provider.generate({
      model: feature.config.model,
      system,
      messages,
      signal: stream.signal,
    })) {
      if (event.type === 'text') {
        produced += event.text;
        stream.send({ type: 'delta', text: event.text });
      } else {
        inputTokens = event.inputTokens;
        outputTokens = event.outputTokens;
        model = event.model;
      }
    }
    stream.send({ type: 'done', inputTokens, outputTokens });
  } catch (err) {
    if (!stream.signal.aborted) {
      const appErr = providerErrorToApp(err);
      if (!(err instanceof AiProviderError)) console.error('[novio] AI generation failed', err);
      stream.send({ type: 'error', code: appErr.code, message: appErr.message });
      failure = appErr.message;
    }
  } finally {
    // Interrupted streams carry no usage: estimate (~4 characters per token).
    if (inputTokens === 0 && outputTokens === 0) {
      inputTokens = Math.ceil(
        (system.length + messages.reduce((n, m) => n + m.content.length, 0)) / 4,
      );
      outputTokens = Math.ceil(produced.length / 4);
    }
    await recordUsage(ctx, {
      ...usage,
      config: feature.config,
      model,
      inputTokens,
      outputTokens,
    }).catch(() => {});
    stream.end();
  }
  return { text: produced, error: failure };
}

export function aiRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['ai'];
    const limit = {
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
        keyGenerator: (req: FastifyRequest) => req.auth?.userId ?? req.ip,
      },
    };

    app.get(
      '/status',
      {
        schema: {
          tags,
          summary: 'Fonctionnalités d’IA disponibles pour moi',
          response: { 200: aiStatusSchema },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const settings = await getAiSettings(ctx);
        const write = settings.enabled && Boolean(settings.features.write);
        const ask = settings.enabled && Boolean(settings.features.chat && settings.features.embed);
        const chat = settings.enabled && Boolean(settings.features.chat);
        const transcribe = settings.enabled && Boolean(settings.features.transcribe);
        return {
          enabled: settings.enabled,
          write,
          ask,
          chat,
          transcribe,
          usedTokens: settings.enabled ? await tokensUsedThisMonth(ctx, userId) : 0,
          monthlyTokenLimit: settings.monthlyTokenLimit,
        };
      },
    );

    app.post(
      '/generate',
      {
        config: limit,
        schema: {
          tags,
          summary:
            'Action d’écriture (améliorer, corriger, traduire, résumer…) — réponse en flux SSE',
          description:
            'Flux `text/event-stream` : événements `delta` (texte Markdown), puis `done` (jetons) ou `error`.',
          body: aiGenerateBody,
          response: { 400: errorResponse, 404: errorResponse, 429: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const body = req.body;
        await getMemberRole(ctx.db, body.workspaceId, userId);
        let title: string | null = null;
        if (body.pageId) {
          const { page } = await loadPage(ctx.db, body.pageId, userId);
          if (page.workspaceId !== body.workspaceId) throw badRequest('Page dans un autre espace');
          title = page.title;
        }
        if (body.action === 'custom' && !body.prompt)
          throw badRequest('Consigne manquante', 'AI_PROMPT_REQUIRED');
        if (
          body.action !== 'custom' &&
          body.action !== 'continue' &&
          !body.selection &&
          !body.context
        ) {
          throw badRequest('Aucun texte à traiter', 'AI_TEXT_REQUIRED');
        }
        const settings = await getAiSettings(ctx);
        const feature = requireFeature(await resolveFeature(ctx, 'write', settings));
        await assertQuota(ctx, userId, settings);
        const { system, messages } = buildWriterPrompt(body, title);
        await streamGeneration(ctx, openStream(req, reply), feature, system, messages, {
          userId,
          workspaceId: body.workspaceId,
          feature: `write:${body.action}`,
        });
      },
    );

    app.post(
      '/ask',
      {
        config: limit,
        schema: {
          tags,
          summary: '« Demander à mes notes » : réponse sourcée — flux SSE',
          description:
            'Événements `sources` (pages citées, numérotées), `delta`, puis `done` ou `error`.',
          body: aiAskBody,
          response: { 404: errorResponse, 429: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { workspaceId, question, pageId, save } = req.body;
        await getMemberRole(ctx.db, workspaceId, userId);
        // Saved conversation: its history comes from the server, not from the client.
        let conversation: { id: string; title: string; created: boolean } | null = null;
        let history = req.body.history;
        if (save && req.body.conversationId) {
          const found = await findConversation(ctx, req.body.conversationId, userId);
          if (!found || found.workspaceId !== workspaceId)
            throw notFound('Conversation introuvable');
          conversation = { id: found.id, title: found.title, created: false };
          history = (
            await ctx.db
              .select({ role: aiMessages.role, content: aiMessages.content })
              .from(aiMessages)
              .where(and(eq(aiMessages.conversationId, found.id), isNull(aiMessages.error)))
              .orderBy(desc(aiMessages.createdAt))
              .limit(20)
          )
            .reverse()
            .filter((m) => m.content.trim() !== '');
        }
        const settings = await getAiSettings(ctx);
        const chat = requireFeature(await resolveFeature(ctx, 'chat', settings));
        // Without embeddings, the conversation is limited to the open page.
        const embed = await resolveFeature(ctx, 'embed', settings);
        if (!embed && !pageId) requireFeature(embed);
        await assertQuota(ctx, userId, settings);

        // The open page (if the user can read it) is the first source.
        const byPage = new Map<
          string,
          { n: number; title: string; icon: string | null; excerpts: string[] }
        >();
        if (pageId) {
          const page = await loadPage(ctx.db, pageId, userId).catch(() => null);
          if (page && page.page.workspaceId === workspaceId) {
            await flushPages(ctx.redis, [pageId]);
            const [content] = await ctx.db
              .select({ text: pageContents.contentText })
              .from(pageContents)
              .where(eq(pageContents.pageId, pageId));
            byPage.set(pageId, {
              n: 1,
              title: page.page.title,
              icon: page.page.icon,
              excerpts: [(content?.text ?? '').slice(0, 30_000) || '(page vide)'],
            });
          }
        }

        if (embed) {
          // Follow-up questions ("et pour lui ?") are searched with the previous question.
          const previous = [...history].reverse().find((m) => m.role === 'user')?.content ?? '';
          let vector: number[];
          try {
            const res = await embed.provider.embed(
              [previous ? `${previous.slice(0, 500)}\n${question}` : question],
              embed.config.model,
            );
            vector = res.vectors[0]!;
            await recordUsage(ctx, {
              userId,
              workspaceId,
              feature: 'embed',
              config: embed.config,
              inputTokens: res.inputTokens,
              outputTokens: 0,
            });
          } catch (err) {
            throw providerErrorToApp(err);
          }
          const chunks = await retrieve(ctx, workspaceId, userId, vector, embed.config.model);
          // One source number per page, in order of relevance; at most 5 pages.
          for (const c of chunks) {
            if (c.pageId === pageId) continue;
            let entry = byPage.get(c.pageId);
            if (!entry) {
              if (byPage.size >= 5) continue;
              entry = { n: byPage.size + 1, title: c.title, icon: c.icon, excerpts: [] };
              byPage.set(c.pageId, entry);
            }
            entry.excerpts.push(c.text.replace(/^# .*\n/, ''));
          }
        }
        const sources: AiSource[] = [...byPage].map(([id, s]) => ({
          n: s.n,
          pageId: id,
          title: s.title,
          icon: s.icon,
        }));
        if (save && !conversation) {
          const title = question.replace(/\s+/g, ' ').slice(0, 80);
          const [row] = await ctx.db
            .insert(aiConversations)
            .values({ userId, workspaceId, title })
            .returning({ id: aiConversations.id });
          conversation = { id: row!.id, title, created: true };
        }
        if (conversation) {
          await ctx.db
            .insert(aiMessages)
            .values({ conversationId: conversation.id, role: 'user', content: question });
        }
        const stream = openStream(req, reply);
        if (conversation?.created)
          stream.send({ type: 'conversation', id: conversation.id, title: conversation.title });
        stream.send({ type: 'sources', sources });
        let answer: { text: string; error: string | null };
        if (sources.length === 0 && history.length === 0) {
          answer = {
            text: "Je n'ai trouvé aucune note en rapport avec cette question.",
            error: null,
          };
          stream.send({ type: 'delta', text: answer.text });
          stream.send({ type: 'done', inputTokens: 0, outputTokens: 0 });
          stream.end();
        } else {
          answer = await streamGeneration(
            ctx,
            stream,
            chat,
            ASK_SYSTEM,
            buildAskPrompt(question, [...byPage.values()], history, pageId ? 1 : null),
            { userId, workspaceId, feature: 'ask' },
          );
        }
        if (conversation) {
          // Kept even when interrupted (what was produced) so the history matches the screen.
          await ctx.db.insert(aiMessages).values({
            conversationId: conversation.id,
            role: 'assistant',
            content: answer.text,
            sources,
            error: answer.error,
          });
          await ctx.db
            .update(aiConversations)
            .set({ updatedAt: new Date() })
            .where(eq(aiConversations.id, conversation.id));
        }
      },
    );

    // ---------------------------------------------------------------- saved conversations

    app.get(
      '/conversations',
      {
        schema: {
          tags,
          summary: 'Mes conversations « Demander à mes notes » dans un espace',
          querystring: aiConversationsQuery,
          response: { 200: z.array(aiConversationSummarySchema), 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { workspaceId } = req.query;
        await getMemberRole(ctx.db, workspaceId, userId);
        const rows = await ctx.db
          .select({
            id: aiConversations.id,
            title: aiConversations.title,
            updatedAt: aiConversations.updatedAt,
          })
          .from(aiConversations)
          .where(
            and(eq(aiConversations.userId, userId), eq(aiConversations.workspaceId, workspaceId)),
          )
          .orderBy(desc(aiConversations.updatedAt))
          .limit(200);
        return rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() }));
      },
    );

    app.get(
      '/conversations/:id',
      {
        schema: {
          tags,
          summary: 'Une conversation et ses messages',
          params: idParams,
          response: { 200: aiConversationSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const found = await findConversation(ctx, req.params.id, userId);
        if (!found) throw notFound('Conversation introuvable');
        await getMemberRole(ctx.db, found.workspaceId, userId);
        const messages = await ctx.db
          .select()
          .from(aiMessages)
          .where(eq(aiMessages.conversationId, found.id))
          .orderBy(asc(aiMessages.createdAt));
        // Cited pages: only those the user can still read, with their current title.
        const ids = [...new Set(messages.flatMap((m) => (m.sources ?? []).map((s) => s.pageId)))];
        const readable = ids.length
          ? await ctx.db
              .select({ id: pages.id, title: pages.title, icon: pages.icon })
              .from(pages)
              .where(and(inArray(pages.id, ids), isNull(pages.deletedAt), visibleTo(userId)))
          : [];
        const byId = new Map(readable.map((p) => [p.id, p]));
        return {
          id: found.id,
          title: found.title,
          workspaceId: found.workspaceId,
          updatedAt: found.updatedAt.toISOString(),
          messages: messages.map((m) => ({
            role: m.role,
            content: m.content,
            error: m.error,
            sources: (m.sources ?? []).flatMap((src) => {
              const p = byId.get(src.pageId);
              return p ? [{ n: src.n, pageId: p.id, title: p.title, icon: p.icon }] : [];
            }),
          })),
        };
      },
    );

    app.patch(
      '/conversations/:id',
      {
        schema: {
          tags,
          summary: 'Renommer une conversation',
          params: idParams,
          body: renameAiConversationBody,
          response: { 200: aiConversationSummarySchema, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const found = await findConversation(ctx, req.params.id, userId);
        if (!found) throw notFound('Conversation introuvable');
        const [row] = await ctx.db
          .update(aiConversations)
          .set({ title: req.body.title })
          .where(eq(aiConversations.id, found.id))
          .returning();
        return { id: row!.id, title: row!.title, updatedAt: row!.updatedAt.toISOString() };
      },
    );

    app.delete(
      '/conversations/:id',
      {
        schema: {
          tags,
          summary: 'Supprimer une conversation',
          params: idParams,
          response: { 204: noContent, 404: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const found = await findConversation(ctx, req.params.id, userId);
        if (!found) throw notFound('Conversation introuvable');
        await ctx.db.delete(aiConversations).where(eq(aiConversations.id, found.id));
        reply.code(204).send(null);
      },
    );
  };
}

/** Administration of AI providers, models per feature, quotas and usage (`/api/admin/ai`). */
export function aiAdminRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.requireAdmin);
    const tags = ['admin'];

    app.get(
      '/',
      { schema: { tags, summary: 'Réglages de l’IA', response: { 200: aiAdminSettingsSchema } } },
      async () => {
        const settings = await getAiSettings(ctx);
        const [stats] = await ctx.db
          .select({
            chunks: sql<number>`count(*)::int`,
            pages: sql<number>`count(distinct ${pageChunks.pageId})::int`,
          })
          .from(pageChunks);
        return {
          ...settings,
          allowedByServer: ctx.config.AI_ENABLED,
          index: { chunks: stats?.chunks ?? 0, pages: stats?.pages ?? 0 },
        };
      },
    );

    app.put(
      '/',
      {
        schema: {
          tags,
          summary: 'Modifier les réglages de l’IA',
          body: aiSettingsSchema,
          response: { 200: aiSettingsSchema, 400: errorResponse },
        },
      },
      async (req) => {
        const next = req.body;
        for (const feature of Object.values(next.features)) {
          if (!feature) continue;
          const [provider] = await ctx.db
            .select()
            .from(aiProviders)
            .where(eq(aiProviders.id, feature.providerId));
          if (!provider) throw badRequest('Fournisseur inconnu', 'AI_UNKNOWN_PROVIDER');
        }
        if (next.features.transcribe) {
          const [provider] = await ctx.db
            .select()
            .from(aiProviders)
            .where(eq(aiProviders.id, next.features.transcribe.providerId));
          if (provider?.kind === 'anthropic') {
            throw badRequest(
              'Anthropic ne transcrit pas l’audio : choisissez un fournisseur compatible OpenAI (OpenAI, Whisper auto-hébergé…)',
              'AI_TRANSCRIBE_UNSUPPORTED',
            );
          }
        }
        if (next.features.embed) {
          const [provider] = await ctx.db
            .select()
            .from(aiProviders)
            .where(eq(aiProviders.id, next.features.embed.providerId));
          if (provider?.kind === 'anthropic') {
            throw badRequest(
              "Anthropic ne fournit pas d'embeddings : choisissez un fournisseur compatible OpenAI",
              'AI_EMBED_UNSUPPORTED',
            );
          }
        }
        const previous = await getAiSettings(ctx);
        await saveAiSettings(ctx, next);
        const embedChanged =
          JSON.stringify(previous.features.embed) !== JSON.stringify(next.features.embed) ||
          previous.enabled !== next.enabled;
        if (next.enabled && next.features.embed && embedChanged && ctx.config.AI_ENABLED)
          await scheduleFullIndex(ctx);
        return getAiSettings(ctx);
      },
    );

    app.post(
      '/reindex',
      {
        schema: {
          tags,
          summary: 'Mettre à jour l’index sémantique de toutes les pages',
          response: { 204: noContent },
        },
      },
      async (_req, reply) => {
        await scheduleFullIndex(ctx);
        reply.code(204).send(null);
      },
    );

    // ---------------------------------------------------------------- providers

    app.get(
      '/providers',
      { schema: { tags, response: { 200: z.array(aiProviderSchema) } } },
      async () =>
        (await ctx.db.select().from(aiProviders).orderBy(asc(aiProviders.createdAt))).map(
          toProviderDto,
        ),
    );

    app.post(
      '/providers',
      {
        schema: {
          tags,
          summary: 'Ajouter un fournisseur (la clé est chiffrée, jamais renvoyée)',
          body: aiProviderBody,
          response: { 201: aiProviderSchema },
        },
      },
      async (req, reply) => {
        const { apiKey, ...rest } = req.body;
        const [row] = await ctx.db
          .insert(aiProviders)
          .values({
            ...rest,
            baseUrl: rest.baseUrl ?? null,
            apiKeyEnc: apiKey ? ctx.secrets.encrypt(apiKey) : null,
          })
          .returning();
        reply.code(201);
        return toProviderDto(row!);
      },
    );

    app.patch(
      '/providers/:id',
      {
        schema: {
          tags,
          params: idParams,
          body: aiProviderBody.partial(),
          response: { 200: aiProviderSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const { apiKey, ...rest } = req.body;
        const [row] = await ctx.db
          .update(aiProviders)
          .set({
            ...rest,
            ...(apiKey === undefined
              ? {}
              : { apiKeyEnc: apiKey ? ctx.secrets.encrypt(apiKey) : null }),
          })
          .where(eq(aiProviders.id, req.params.id))
          .returning();
        if (!row) throw notFound('Fournisseur introuvable');
        return toProviderDto(row);
      },
    );

    app.delete(
      '/providers/:id',
      { schema: { tags, params: idParams, response: { 204: noContent, 400: errorResponse } } },
      async (req, reply) => {
        const settings = await getAiSettings(ctx);
        if (Object.values(settings.features).some((f) => f?.providerId === req.params.id)) {
          throw badRequest(
            'Ce fournisseur est utilisé par une fonctionnalité : changez-la d’abord',
            'AI_PROVIDER_IN_USE',
          );
        }
        await ctx.db.delete(aiProviders).where(eq(aiProviders.id, req.params.id));
        reply.code(204).send(null);
      },
    );

    app.get(
      '/providers/:id/models',
      {
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
        schema: {
          tags,
          summary: 'Modèles proposés par un fournisseur (suggestions)',
          params: idParams,
          response: {
            200: z.object({ models: z.array(z.string()), error: z.string().optional() }),
            404: errorResponse,
          },
        },
      },
      async (req) => {
        const [row] = await ctx.db
          .select()
          .from(aiProviders)
          .where(eq(aiProviders.id, req.params.id));
        if (!row) throw notFound('Fournisseur introuvable');
        const provider = createProvider({
          kind: row.kind === 'anthropic' ? 'anthropic' : 'openai',
          baseUrl: row.baseUrl,
          apiKey: row.apiKeyEnc ? ctx.secrets.decrypt(row.apiKeyEnc) : null,
        });
        try {
          return { models: await provider.listModels(AbortSignal.timeout(15_000)) };
        } catch (err) {
          return { models: [], error: err instanceof Error ? err.message : 'Échec' };
        }
      },
    );

    app.post(
      '/test',
      {
        config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
        schema: {
          tags,
          summary: 'Tester un fournisseur et un modèle (génération, embeddings ou transcription)',
          body: z.object({
            providerId: z.uuid(),
            model: z.string().min(1).max(200),
            type: z.enum(['generate', 'embed', 'transcribe']),
          }),
          response: { 200: aiTestResultSchema },
        },
      },
      async (req) => {
        const [row] = await ctx.db
          .select()
          .from(aiProviders)
          .where(eq(aiProviders.id, req.body.providerId));
        if (!row) throw notFound('Fournisseur introuvable');
        const provider: AiProvider = createProvider({
          kind: row.kind === 'anthropic' ? 'anthropic' : 'openai',
          baseUrl: row.baseUrl,
          apiKey: row.apiKeyEnc ? ctx.secrets.decrypt(row.apiKeyEnc) : null,
        });
        const signal = AbortSignal.timeout(60_000);
        try {
          if (req.body.type === 'transcribe') {
            await provider.transcribe(await silence(1), 'test.ogg', req.body.model, { signal });
            return { ok: true, message: 'Transcription disponible' };
          }
          if (req.body.type === 'embed') {
            const { vectors } = await provider.embed(['Test de Novio'], req.body.model, signal);
            return {
              ok: true,
              message: `Embeddings disponibles (${vectors[0]?.length ?? 0} dimensions)`,
            };
          }
          let text = '';
          for await (const event of provider.generate({
            model: req.body.model,
            system: 'Réponds en un seul mot.',
            messages: [{ role: 'user', content: 'Réponds « OK ».' }],
            maxTokens: 1024,
            signal,
          })) {
            if (event.type === 'text') text += event.text;
          }
          return { ok: true, message: `Réponse reçue : « ${text.trim().slice(0, 80)} »` };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : 'Échec' };
        }
      },
    );

    // ---------------------------------------------------------------- usage

    app.get(
      '/usage',
      {
        schema: {
          tags,
          summary:
            'Consommation du mois (jetons et coût estimé, par utilisateur et par fonctionnalité)',
          querystring: z.object({
            month: z
              .string()
              .regex(/^\d{4}-\d{2}$/)
              .optional(),
          }),
          response: { 200: aiUsageReportSchema },
        },
      },
      async (req) => {
        const now = new Date();
        const month =
          req.query.month ??
          `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
        const [y, m] = month.split('-').map(Number) as [number, number];
        const from = new Date(Date.UTC(y, m - 1, 1));
        const to = new Date(Date.UTC(y, m, 1));
        const range = and(gte(aiUsage.createdAt, from), lt(aiUsage.createdAt, to));
        const rows = await ctx.db
          .select({
            userId: aiUsage.userId,
            name: users.name,
            inputTokens: sql<number>`sum(${aiUsage.inputTokens})::int`,
            outputTokens: sql<number>`sum(${aiUsage.outputTokens})::int`,
            cost: sql<number>`sum(${aiUsage.costEstimate})::float`,
            calls: sql<number>`count(*)::int`,
          })
          .from(aiUsage)
          .leftJoin(users, eq(users.id, aiUsage.userId))
          .where(range)
          .groupBy(aiUsage.userId, users.name)
          .orderBy(sql`sum(${aiUsage.inputTokens} + ${aiUsage.outputTokens}) desc`);
        const byFeature = await ctx.db
          .select({
            feature: sql<string>`split_part(${aiUsage.feature}, ':', 1)`,
            inputTokens: sql<number>`sum(${aiUsage.inputTokens})::int`,
            outputTokens: sql<number>`sum(${aiUsage.outputTokens})::int`,
            cost: sql<number>`sum(${aiUsage.costEstimate})::float`,
          })
          .from(aiUsage)
          .where(range)
          .groupBy(sql`split_part(${aiUsage.feature}, ':', 1)`);
        return {
          month,
          rows: rows.map((r) => ({
            ...r,
            name: r.userId ? (r.name ?? 'Compte supprimé') : 'Indexation (tâche de fond)',
          })),
          byFeature,
        };
      },
    );
  };
}
