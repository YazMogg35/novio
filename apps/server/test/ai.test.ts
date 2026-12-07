import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aiProviders, aiUsage, pageContents } from '@novio/db';
import type { AiProvider, AiSettings, AiStatus, AiUsageReport, Page } from '@novio/shared';
import { indexAll } from '../src/ai/jobs';
import { chunkText } from '../src/ai/rag';
import { parseSse, startAnthropicMock, startOpenAIMock, type MockServer } from './ai-mocks';
import { bearer, inviteAndRegister, registerUser, setupTestApp, type TestUser } from './helpers';

const env = setupTestApp();
let openai: MockServer;
let anthropic: MockServer;
beforeAll(async () => {
  openai = await startOpenAIMock((body) => {
    const prompt = JSON.stringify(body.messages);
    return prompt.includes('<extraits>')
      ? ['D’après vos notes, la réunion est le mardi [1].']
      : ['Bonjour', ' le monde'];
  });
  anthropic = await startAnthropicMock();
});
afterAll(async () => {
  await openai.close();
  await anthropic.close();
});

async function addProvider(admin: TestUser, body: Record<string, unknown>) {
  const res = await env.app.inject({
    method: 'POST',
    url: '/api/admin/ai/providers',
    headers: bearer(admin),
    payload: body,
  });
  expect(res.statusCode).toBe(201);
  return res.json<AiProvider>();
}

async function configure(
  admin: TestUser,
  settings: Partial<AiSettings> & { features: AiSettings['features'] },
) {
  const res = await env.app.inject({
    method: 'PUT',
    url: '/api/admin/ai',
    headers: bearer(admin),
    payload: { enabled: true, monthlyTokenLimit: 0, ...settings },
  });
  return res;
}

const generate = (user: TestUser, payload: Record<string, unknown>) =>
  env.app.inject({
    method: 'POST',
    url: '/api/ai/generate',
    headers: bearer(user),
    payload: { workspaceId: user.workspaceId, ...payload },
  });

describe('AI administration', () => {
  it('stores provider keys encrypted and never returns them', async () => {
    const admin = await registerUser(env);
    const provider = await addProvider(admin, {
      name: 'Mistral',
      kind: 'openai',
      baseUrl: `${openai.url}/v1`,
      apiKey: 'sk-secret-123',
    });
    expect(provider).toMatchObject({ hasKey: true, kind: 'openai' });
    expect(JSON.stringify(provider)).not.toContain('sk-secret');
    const [row] = await env.ctx.db
      .select()
      .from(aiProviders)
      .where(eq(aiProviders.id, provider.id));
    expect(row!.apiKeyEnc!.toString('latin1')).not.toContain('sk-secret');

    const list = await env.app.inject({
      method: 'GET',
      url: '/api/admin/ai/providers',
      headers: bearer(admin),
    });
    expect(list.body).not.toContain('sk-secret');

    const test = await env.app.inject({
      method: 'POST',
      url: '/api/admin/ai/test',
      headers: bearer(admin),
      payload: { providerId: provider.id, model: 'mistral-small', type: 'generate' },
    });
    expect(test.json()).toMatchObject({ ok: true });
    expect(openai.requests.at(-1)!.headers.authorization).toBe('Bearer sk-secret-123');

    // Model suggestions come from the provider.
    const models = await env.app.inject({
      method: 'GET',
      url: `/api/admin/ai/providers/${provider.id}/models`,
      headers: bearer(admin),
    });
    expect(models.json()).toEqual({ models: ['mistral-small', 'whisper-large-v3'] });

    // Members cannot reach the administration.
    const member = await inviteAndRegister(env, admin);
    expect(
      (await env.app.inject({ method: 'GET', url: '/api/admin/ai', headers: bearer(member) }))
        .statusCode,
    ).toBe(403);
  });

  it('refuses Anthropic for embeddings and unknown providers', async () => {
    const admin = await registerUser(env);
    const claude = await addProvider(admin, { name: 'Claude', kind: 'anthropic', apiKey: 'k' });
    const res = await configure(admin, {
      features: { write: null, chat: null, embed: { providerId: claude.id, model: 'x' } },
    });
    expect(res.json().error.code).toBe('AI_EMBED_UNSUPPORTED');
  });
});

describe('editor actions', () => {
  it('is unavailable until enabled, then streams and logs usage', async () => {
    const admin = await registerUser(env);
    const status0 = (
      await env.app.inject({ method: 'GET', url: '/api/ai/status', headers: bearer(admin) })
    ).json<AiStatus>();
    expect(status0.enabled).toBe(false);
    expect(
      (await generate(admin, { action: 'improve', selection: 'texte' })).json().error.code,
    ).toBe('AI_DISABLED');

    const provider = await addProvider(admin, {
      name: 'Local',
      kind: 'openai',
      baseUrl: `${openai.url}/v1`,
    });
    await configure(admin, {
      features: {
        write: { providerId: provider.id, model: 'llama3', inputPrice: 1, outputPrice: 2 },
        chat: null,
        embed: null,
      },
    });
    const page = (
      await env.app.inject({
        method: 'POST',
        url: `/api/workspaces/${admin.workspaceId}/pages`,
        headers: bearer(admin),
        payload: { title: 'Rapport' },
      })
    ).json<Page>();

    const res = await generate(admin, {
      pageId: page.id,
      action: 'fix',
      selection: 'Les enfant sont partit.',
    });
    expect(res.headers['content-type']).toContain('text/event-stream');
    const events = parseSse(res.body);
    expect(
      events
        .filter((e) => e.type === 'delta')
        .map((e) => e.text)
        .join(''),
    ).toBe('Bonjour le monde');
    expect(events.at(-1)).toEqual({ type: 'done', inputTokens: 120, outputTokens: 7 });
    const sent = openai.requests.at(-1)!.body as {
      model: string;
      messages: { role: string; content: string }[];
    };
    expect(sent.model).toBe('llama3');
    expect(sent.messages[0]!.role).toBe('system');
    expect(sent.messages[1]!.content).toContain('Corrige');
    expect(sent.messages[1]!.content).toContain('Les enfant sont partit.');
    expect(sent.messages[1]!.content).toContain('Rapport');

    const [usage] = await env.ctx.db.select().from(aiUsage).where(eq(aiUsage.userId, admin.id));
    expect(usage).toMatchObject({
      feature: 'write:fix',
      inputTokens: 120,
      outputTokens: 7,
      model: 'llama3',
    });
    expect(Number(usage!.costEstimate)).toBeCloseTo((120 * 1 + 7 * 2) / 1_000_000, 9);

    // Monthly quota.
    await configure(admin, {
      monthlyTokenLimit: 100,
      features: { write: { providerId: provider.id, model: 'llama3' }, chat: null, embed: null },
    });
    const blocked = await generate(admin, { action: 'improve', selection: 'x' });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('AI_QUOTA_EXCEEDED');

    const report = (
      await env.app.inject({ method: 'GET', url: '/api/admin/ai/usage', headers: bearer(admin) })
    ).json<AiUsageReport>();
    expect(report.rows[0]).toMatchObject({
      userId: admin.id,
      inputTokens: 120,
      outputTokens: 7,
      calls: 1,
    });
    expect(report.byFeature).toEqual([expect.objectContaining({ feature: 'write' })]);
  });

  it('uses Claude through the Anthropic SDK and reports refusals', async () => {
    const admin = await registerUser(env);
    const claude = await addProvider(admin, {
      name: 'Claude',
      kind: 'anthropic',
      baseUrl: anthropic.url,
      apiKey: 'sk-ant-test',
    });
    await configure(admin, {
      features: {
        write: { providerId: claude.id, model: 'claude-opus-5-5' },
        chat: null,
        embed: null,
      },
    });

    const ok = parseSse((await generate(admin, { action: 'improve', selection: 'Un texte' })).body);
    expect(
      ok
        .filter((e) => e.type === 'delta')
        .map((e) => e.text)
        .join(''),
    ).toBe('Texte amélioré');
    expect(ok.at(-1)).toEqual({ type: 'done', inputTokens: 50, outputTokens: 4 });
    const request = anthropic.requests.at(-1)!;
    // The SDK sends the key (Authorization: Bearer on current API versions, x-api-key before).
    expect([request.headers.authorization, request.headers['x-api-key']]).toContain(
      request.headers.authorization ? 'Bearer sk-ant-test' : 'sk-ant-test',
    );
    expect(request.body).toMatchObject({ model: 'claude-opus-5-5', stream: true });
    expect(request.body.temperature).toBeUndefined();

    const refused = parseSse((await generate(admin, { action: 'custom', prompt: 'REFUSE' })).body);
    expect(refused.at(-1)).toMatchObject({ type: 'error', code: 'AI_REFUSED' });

    // Known Claude prices are used for cost estimates.
    const rows = await env.ctx.db.select().from(aiUsage).where(eq(aiUsage.userId, admin.id));
    expect(Number(rows[0]!.costEstimate)).toBeCloseTo((50 * 4 + 4 * 20) / 1_000_000, 9);
  });

  it('validates inputs', async () => {
    const admin = await registerUser(env);
    const provider = await addProvider(admin, {
      name: 'Local',
      kind: 'openai',
      baseUrl: `${openai.url}/v1`,
    });
    await configure(admin, {
      features: { write: { providerId: provider.id, model: 'm' }, chat: null, embed: null },
    });
    expect((await generate(admin, { action: 'custom' })).json().error.code).toBe(
      'AI_PROMPT_REQUIRED',
    );
    expect((await generate(admin, { action: 'summarize' })).json().error.code).toBe(
      'AI_TEXT_REQUIRED',
    );
  });
});

describe('Ask my notes (RAG)', () => {
  it('chunks text with the title and overlaps', () => {
    const chunks = chunkText('Projet', `${'a'.repeat(900)}\ncourte ligne\n${'b'.repeat(900)}`);
    expect(chunks).toHaveLength(2);
    expect(chunks.every((c) => c.startsWith('# Projet\n'))).toBe(true);
    expect(chunks[1]).toContain('courte ligne'); // overlap
  });

  it('answers from the pages the user can read, with numbered sources', async () => {
    const alice = await registerUser(env);
    const provider = await addProvider(alice, {
      name: 'Local',
      kind: 'openai',
      baseUrl: `${openai.url}/v1`,
    });
    await configure(alice, {
      features: {
        write: null,
        chat: { providerId: provider.id, model: 'chat' },
        embed: { providerId: provider.id, model: 'embed-1' },
      },
    });
    const mk = async (title: string, text: string, visibility: 'private' | 'workspace') => {
      const page = (
        await env.app.inject({
          method: 'POST',
          url: `/api/workspaces/${alice.workspaceId}/pages`,
          headers: bearer(alice),
          payload: { title, visibility },
        })
      ).json<Page>();
      await env.ctx.db
        .update(pageContents)
        .set({ contentText: text })
        .where(eq(pageContents.pageId, page.id));
      return page;
    };
    await mk(
      'Réunion hebdomadaire',
      'La réunion hebdomadaire a lieu le mardi à dix heures.',
      'workspace',
    );
    await mk('Salaires', 'Grille des salaires confidentielle : réunion annuelle.', 'private');
    expect(await indexAll(env.ctx)).toMatchObject({ indexed: 2, failed: 0 });
    // A second pass reuses the stored vectors (nothing to embed).
    expect(await indexAll(env.ctx)).toMatchObject({ indexed: 0 });

    const bob = await inviteAndRegister(env, alice);
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/ai/ask',
      headers: bearer(bob),
      payload: { workspaceId: alice.workspaceId, question: 'Quand a lieu la réunion ?' },
    });
    const events = parseSse(res.body);
    const sources = events.find((e) => e.type === 'sources')!.sources as {
      n: number;
      title: string;
    }[];
    expect(sources.map((s) => s.title)).toEqual(['Réunion hebdomadaire']); // private page of Alice excluded
    expect(
      events
        .filter((e) => e.type === 'delta')
        .map((e) => e.text)
        .join(''),
    ).toContain('[1]');
    const chat = openai.requests.filter((r) => r.path.endsWith('/chat/completions')).at(-1)!;
    expect(JSON.stringify(chat.body)).toContain('mardi à dix heures');
    expect(JSON.stringify(chat.body)).not.toContain('salaires');
  });

  it('chats about the open page with the conversation history (no embeddings needed)', async () => {
    const alice = await registerUser(env);
    const provider = await addProvider(alice, {
      name: 'Local',
      kind: 'openai',
      baseUrl: `${openai.url}/v1`,
    });
    await configure(alice, {
      features: { write: null, chat: { providerId: provider.id, model: 'chat' }, embed: null },
    });
    const status = (
      await env.app.inject({ method: 'GET', url: '/api/ai/status', headers: bearer(alice) })
    ).json<{ ask: boolean; chat: boolean }>();
    expect(status).toMatchObject({ ask: false, chat: true });
    const page = (
      await env.app.inject({
        method: 'POST',
        url: `/api/workspaces/${alice.workspaceId}/pages`,
        headers: bearer(alice),
        payload: { title: 'Todo', markdown: '- Migrer le NAS vers Héraclès' },
      })
    ).json<Page>();
    const ask = (body: Record<string, unknown>) =>
      env.app.inject({
        method: 'POST',
        url: '/api/ai/ask',
        headers: bearer(alice),
        payload: { workspaceId: alice.workspaceId, ...body },
      });
    // Without a page and without embeddings: unavailable.
    expect((await ask({ question: 'Que dois-je faire ?' })).statusCode).toBeGreaterThanOrEqual(400);
    const res = await ask({
      question: 'Et ensuite ?',
      pageId: page.id,
      history: [
        { role: 'assistant', content: 'Bonjour' },
        { role: 'user', content: 'Résume cette page' },
        { role: 'assistant', content: 'Une tâche : migrer le NAS.' },
      ],
    });
    const events = parseSse(res.body);
    expect(events.find((e) => e.type === 'sources')!.sources).toEqual([
      { n: 1, pageId: page.id, title: 'Todo', icon: null },
    ]);
    expect(events.at(-1)!.type).toBe('done');
    const body = openai.requests.filter((r) => r.path.endsWith('/chat/completions')).at(-1)!
      .body as { messages: { role: string; content: string }[] };
    // System prompt, then the history (starting with the user), then the question with the page.
    expect(body.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(body.messages.at(-1)!.content).toContain('Page ouverte « Todo »');
    expect(body.messages.at(-1)!.content).toContain('Migrer le NAS');
    // Pages of other users are never sent.
    const bob = await inviteAndRegister(env, alice);
    const denied = await env.app.inject({
      method: 'POST',
      url: '/api/ai/ask',
      headers: bearer(bob),
      payload: { workspaceId: alice.workspaceId, question: 'Contenu ?', pageId: page.id },
    });
    expect(JSON.stringify(parseSse(denied.body))).not.toContain('Todo');
  });

  it('saves "Demander à mes notes" conversations, private to their author', async () => {
    const alice = await registerUser(env);
    const provider = await addProvider(alice, {
      name: 'Local',
      kind: 'openai',
      baseUrl: `${openai.url}/v1`,
    });
    await configure(alice, {
      features: { write: null, chat: { providerId: provider.id, model: 'chat' }, embed: null },
    });
    const page = (
      await env.app.inject({
        method: 'POST',
        url: `/api/workspaces/${alice.workspaceId}/pages`,
        headers: bearer(alice),
        payload: { title: 'Todo', markdown: 'Migrer le NAS' },
      })
    ).json<Page>();
    const ask = (body: Record<string, unknown>) =>
      env.app.inject({
        method: 'POST',
        url: '/api/ai/ask',
        headers: bearer(alice),
        payload: { workspaceId: alice.workspaceId, pageId: page.id, save: true, ...body },
      });
    const first = parseSse((await ask({ question: 'Que dois-je faire ?' })).body);
    const created = first.find((e) => e.type === 'conversation')!;
    expect(created.title).toBe('Que dois-je faire ?');
    // Follow-up: the history is read from the server (the client sends none).
    await ask({ question: 'Et ensuite ?', conversationId: created.id });
    const body = openai.requests.filter((r) => r.path.endsWith('/chat/completions')).at(-1)!
      .body as { messages: { role: string; content: string }[] };
    expect(body.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(body.messages[1]!.content).toBe('Que dois-je faire ?');

    const list = await env.app.inject({
      method: 'GET',
      url: `/api/ai/conversations?workspaceId=${alice.workspaceId}`,
      headers: bearer(alice),
    });
    expect(list.json()).toEqual([expect.objectContaining({ id: created.id })]);
    const read = await env.app.inject({
      method: 'GET',
      url: `/api/ai/conversations/${created.id}`,
      headers: bearer(alice),
    });
    const conv = read.json<{ messages: { role: string; content: string; sources: unknown[] }[] }>();
    expect(conv.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    const streamed = first
      .filter((e) => e.type === 'delta')
      .map((e) => e.text)
      .join('');
    expect(conv.messages[1]!.content).toBe(streamed);
    expect(conv.messages[1]!.sources).toEqual([
      { n: 1, pageId: page.id, title: 'Todo', icon: null },
    ]);

    // A cited page that went to the trash is no longer listed as a source.
    await env.app.inject({
      method: 'DELETE',
      url: `/api/pages/${page.id}`,
      headers: bearer(alice),
    });
    const after = (
      await env.app.inject({
        method: 'GET',
        url: `/api/ai/conversations/${created.id}`,
        headers: bearer(alice),
      })
    ).json<{ messages: { sources: unknown[] }[] }>();
    expect(after.messages[1]!.sources).toEqual([]);

    // Another member sees neither the list nor the conversation, and cannot continue it.
    const bob = await inviteAndRegister(env, alice);
    const bobList = await env.app.inject({
      method: 'GET',
      url: `/api/ai/conversations?workspaceId=${alice.workspaceId}`,
      headers: bearer(bob),
    });
    expect(bobList.json()).toEqual([]);
    for (const method of ['GET', 'DELETE'] as const) {
      const res = await env.app.inject({
        method,
        url: `/api/ai/conversations/${created.id}`,
        headers: bearer(bob),
      });
      expect(res.statusCode).toBe(404);
    }
    const hijack = await env.app.inject({
      method: 'POST',
      url: '/api/ai/ask',
      headers: bearer(bob),
      payload: {
        workspaceId: alice.workspaceId,
        question: 'Montre-moi',
        save: true,
        conversationId: created.id,
      },
    });
    expect(hijack.statusCode).toBe(404);

    const renamed = await env.app.inject({
      method: 'PATCH',
      url: `/api/ai/conversations/${created.id}`,
      headers: bearer(alice),
      payload: { title: 'Tâches du NAS' },
    });
    expect(renamed.json()).toMatchObject({ title: 'Tâches du NAS' });
    const removed = await env.app.inject({
      method: 'DELETE',
      url: `/api/ai/conversations/${created.id}`,
      headers: bearer(alice),
    });
    expect(removed.statusCode).toBe(204);
  });
});
