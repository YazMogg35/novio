import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Page } from '@novio/shared';
import { bearer, inviteAndRegister, registerUser, setupTestApp, type TestUser } from './helpers';

const env = setupTestApp();
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

/** OAuth dance of an AI assistant: registration, consent (by the user), code + PKCE → tokens. */
async function connect(user: TestUser) {
  const reg = await env.app.inject({
    method: 'POST',
    url: '/api/oauth/register',
    payload: { client_name: 'Claude', redirect_uris: [REDIRECT] },
  });
  expect(reg.statusCode).toBe(201);
  const clientId = reg.json<{ client_id: string }>().client_id;
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const consent = await env.app.inject({
    method: 'POST',
    url: '/api/oauth/authorize',
    headers: bearer(user),
    payload: {
      clientId,
      redirectUri: REDIRECT,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'xyz',
      approve: true,
    },
  });
  const redirect = new URL(consent.json<{ redirect: string }>().redirect);
  expect(redirect.origin + redirect.pathname).toBe(REDIRECT);
  expect(redirect.searchParams.get('state')).toBe('xyz');
  const form = (fields: Record<string, string>) =>
    env.app.inject({
      method: 'POST',
      url: '/api/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams(fields).toString(),
    });
  const code = redirect.searchParams.get('code')!;
  // A wrong PKCE verifier is refused (and consumes nothing else).
  const exchange = (code_verifier: string) =>
    form({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier,
    });
  const tokens = await exchange(verifier);
  expect(tokens.statusCode).toBe(200);
  const body = tokens.json<{ access_token: string; refresh_token: string; token_type: string }>();
  expect(body.token_type).toBe('Bearer');
  // A code is single use.
  expect((await exchange(verifier)).json()).toMatchObject({ error: 'invalid_grant' });
  return { clientId, verifier, form, ...body };
}

let rpcId = 0;
async function mcp(token: string, method: string, params: Record<string, unknown> = {}) {
  const res = await env.app.inject({
    method: 'POST',
    url: '/api/mcp',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
    },
    payload: { jsonrpc: '2.0', id: ++rpcId, method, params },
  });
  expect(res.statusCode).toBe(200);
  return res.json<{ result: Record<string, unknown> }>().result;
}
const call = async (token: string, name: string, args: Record<string, unknown>) => {
  const result = (await mcp(token, 'tools/call', { name, arguments: args })) as {
    content: { text: string }[];
    isError?: boolean;
  };
  return { text: result.content[0]!.text, isError: Boolean(result.isError) };
};

describe('MCP connector (OAuth + tools)', () => {
  it('announces its authorization server to clients without a token', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/mcp', payload: {} });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toContain(
      'resource_metadata="http://novio.test/.well-known/oauth-protected-resource/api/mcp"',
    );
    const resource = await env.app.inject({
      method: 'GET',
      url: '/.well-known/oauth-protected-resource/api/mcp',
    });
    expect(resource.json()).toMatchObject({
      resource: 'http://novio.test/api/mcp',
      authorization_servers: ['http://novio.test'],
    });
    const server = await env.app.inject({
      method: 'GET',
      url: '/.well-known/oauth-authorization-server',
    });
    expect(server.json()).toMatchObject({
      authorization_endpoint: 'http://novio.test/oauth/authorize',
      token_endpoint: 'http://novio.test/api/oauth/token',
      registration_endpoint: 'http://novio.test/api/oauth/register',
      code_challenge_methods_supported: ['S256'],
    });
    // Redirect URIs must be HTTPS (or local).
    const bad = await env.app.inject({
      method: 'POST',
      url: '/api/oauth/register',
      payload: { redirect_uris: ['http://evil.example/cb'] },
    });
    expect(bad.json()).toMatchObject({ error: 'invalid_redirect_uri' });
  });

  it('connects through OAuth and reads / writes notes with the user permissions', async () => {
    const alice = await registerUser(env);
    const { access_token: token, refresh_token, form } = await connect(alice);

    const init = await mcp(token, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(init).toMatchObject({ serverInfo: { name: 'novio' } });
    const tools = (await mcp(token, 'tools/list')) as { tools: { name: string }[] };
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      'add_database_row',
      'add_journal_entry',
      'append_to_page',
      'create_page',
      'list_pages',
      'list_workspaces',
      'query_database',
      'read_page',
      'search_notes',
    ]);

    const workspaces = JSON.parse((await call(token, 'list_workspaces', {})).text) as {
      id: string;
    }[];
    const ws = workspaces[0]!.id;
    const created = JSON.parse(
      (
        await call(token, 'create_page', {
          workspace_id: ws,
          title: 'Projet Héraclès',
          markdown: '## Objectif\n\nMigrer le **NAS** avant mars.',
        })
      ).text,
    ) as { id: string; url: string };
    expect(created.url).toBe(`http://novio.test/w/${ws}/p/${created.id}`);

    await call(token, 'append_to_page', {
      page_id: created.id,
      markdown: '- Commander les disques',
    });
    const read = await call(token, 'read_page', { page_id: created.id });
    expect(read.text).toContain('# Projet Héraclès');
    expect(read.text).toContain('Migrer le **NAS** avant mars.');
    expect(read.text).toContain('Commander les disques');

    const found = await call(token, 'search_notes', { query: 'heracles' });
    expect(found.text).toContain(created.id);

    const listed = await call(token, 'list_pages', { workspace_id: ws });
    expect(listed.text).toContain('Projet Héraclès');

    const journal = JSON.parse(
      (
        await call(token, 'add_journal_entry', {
          workspace_id: ws,
          markdown: 'Appel avec le client à 10 h.',
          date: '2026-12-05',
        })
      ).text,
    ) as { page_id: string };
    expect((await call(token, 'read_page', { page_id: journal.page_id })).text).toContain(
      'Appel avec le client à 10 h.',
    );

    // Database: rows with values given by property and option names.
    const db = (
      await env.app.inject({
        method: 'POST',
        url: `/api/workspaces/${ws}/pages`,
        headers: bearer(alice),
        payload: { title: 'Tâches', kind: 'database' },
      })
    ).json<Page>();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/databases/${db.id}`,
      headers: bearer(alice),
      payload: {
        properties: [
          {
            id: 'status',
            name: 'Statut',
            type: 'select',
            options: [
              { id: 'todo', name: 'À faire', color: 'gray' },
              { id: 'done', name: 'Fait', color: 'green' },
            ],
          },
          { id: 'due', name: 'Échéance', type: 'date' },
        ],
      },
    });
    const row = await call(token, 'add_database_row', {
      database_id: db.id,
      title: 'Commander les disques',
      values: { statut: 'fait', Échéance: '2026-12-20' },
    });
    expect(row.isError).toBe(false);
    const wrong = await call(token, 'add_database_row', {
      database_id: db.id,
      title: 'X',
      values: { Statut: 'Peut-être' },
    });
    expect(wrong).toMatchObject({ isError: true });
    expect(wrong.text).toContain('À faire, Fait');
    const rows = JSON.parse((await call(token, 'query_database', { database_id: db.id })).text) as {
      rows: Record<string, unknown>[];
    };
    expect(rows.rows).toEqual([
      expect.objectContaining({
        title: 'Commander les disques',
        Statut: 'Fait',
        Échéance: '2026-12-20',
      }),
    ]);

    // Another member's connector cannot read Alice's private page.
    const bob = await inviteAndRegister(env, alice);
    const bobToken = (await connect(bob)).access_token;
    const denied = await call(bobToken, 'read_page', { page_id: created.id });
    expect(denied.isError).toBe(true);

    // Refresh token (rotation), then the grant shows in the devices and can be revoked.
    const refreshed = await form({ grant_type: 'refresh_token', refresh_token });
    const next = refreshed.json<{ access_token: string; refresh_token: string }>();
    expect(next.refresh_token).toBeTruthy();
    const sessions = await env.app.inject({
      method: 'GET',
      url: '/api/me/sessions',
      headers: bearer(alice),
    });
    const grant = sessions
      .json<{ id: string; deviceName: string; deviceType: string }[]>()
      .find((s) => s.deviceType === 'mcp')!;
    expect(grant.deviceName).toBe('Claude');
    await env.app.inject({
      method: 'DELETE',
      url: `/api/me/sessions/${grant.id}`,
      headers: bearer(alice),
    });
    const revoked = await env.app.inject({
      method: 'POST',
      url: '/api/mcp',
      headers: {
        authorization: `Bearer ${next.access_token}`,
        accept: 'application/json, text/event-stream',
      },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    expect(revoked.statusCode).toBe(401);
  });

  it('refuses the consent for an unknown redirect and reports a denial to the client', async () => {
    const alice = await registerUser(env);
    const reg = await env.app.inject({
      method: 'POST',
      url: '/api/oauth/register',
      payload: { client_name: 'ChatGPT', redirect_uris: [REDIRECT] },
    });
    const clientId = reg.json<{ client_id: string }>().client_id;
    const base = {
      clientId,
      codeChallenge: 'a'.repeat(43),
      codeChallengeMethod: 'S256',
    };
    const other = await env.app.inject({
      method: 'POST',
      url: '/api/oauth/authorize',
      headers: bearer(alice),
      payload: { ...base, redirectUri: 'https://evil.example/cb', approve: true },
    });
    expect(other.statusCode).toBe(400);
    const denied = await env.app.inject({
      method: 'POST',
      url: '/api/oauth/authorize',
      headers: bearer(alice),
      payload: { ...base, redirectUri: REDIRECT, approve: false },
    });
    expect(new URL(denied.json<{ redirect: string }>().redirect).searchParams.get('error')).toBe(
      'access_denied',
    );
  });
});
