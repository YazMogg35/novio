import { createHash, randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const alice = { email: 'alice@example.com', password: 'motdepasse-solide-42' };
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

async function login(page: Page) {
  await page.getByLabel('Adresse e-mail').fill(alice.email);
  await page.getByLabel('Mot de passe').fill(alice.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
}

test('connecteur MCP : consentement OAuth, outils et ajout en direct', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(90_000);
  // The assistant registers itself, then sends the user to the consent page (logged out here).
  const reg = await request.post('/api/oauth/register', {
    data: { client_name: 'Claude', redirect_uris: [REDIRECT] },
  });
  const clientId = ((await reg.json()) as { client_id: string }).client_id;
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authorize = `/oauth/authorize?${new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'etat-42',
    scope: 'novio',
  })}`;
  let callback = '';
  await page.route('https://claude.ai/**', (route) => {
    callback = route.request().url();
    return route.fulfill({ status: 200, body: 'ok' });
  });
  await page.goto(authorize);
  await login(page);
  // Back on the consent page after logging in (parameters kept).
  await expect(
    page.getByRole('heading', { name: 'Claude souhaite accéder à Novio' }),
  ).toBeVisible();
  await expect(page.getByText('Compte : alice@example.com')).toBeVisible();
  await page.getByRole('button', { name: 'Autoriser' }).click();
  await expect.poll(() => callback).toContain('code=');
  const back = new URL(callback);
  expect(back.searchParams.get('state')).toBe('etat-42');

  const token = await request.post('/api/oauth/token', {
    form: {
      grant_type: 'authorization_code',
      code: back.searchParams.get('code')!,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
    },
  });
  const { access_token } = (await token.json()) as { access_token: string };
  let id = 0;
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await request.post('/api/mcp', {
      headers: {
        authorization: `Bearer ${access_token}`,
        accept: 'application/json, text/event-stream',
      },
      data: { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } },
    });
    const body = (await res.json()) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    return { text: body.result.content[0]!.text, isError: body.result.isError ?? false };
  };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const result = await call(name, args);
    expect(result.isError).toBe(false);
    return result.text;
  };

  const ws = (JSON.parse(await tool('list_workspaces', {})) as { id: string }[])[0]!.id;
  const created = JSON.parse(
    await tool('create_page', {
      workspace_id: ws,
      title: 'Notes de Claude',
      markdown: 'Première ligne',
    }),
  ) as { id: string; url: string };

  // The page is open in a browser while the assistant appends to it: the text arrives live.
  const viewer = await (await browser.newContext({ locale: 'fr-FR' })).newPage();
  await viewer.goto('/login');
  await login(viewer);
  await expect(viewer.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
  await viewer.goto(new URL(created.url).pathname);
  const editor = viewer.locator('.novio-editor');
  await expect(editor).toContainText('Première ligne');
  await tool('append_to_page', { page_id: created.id, markdown: '- Ajouté par Claude' });
  await expect(editor).toContainText('Ajouté par Claude');
  expect(await tool('read_page', { page_id: created.id })).toContain('Ajouté par Claude');
  await viewer.context().close();

  // The assistant appears in Settings › AI connectors, and can be disconnected.
  await page.goto('/settings/connectors');
  await expect(page.getByTestId('mcp-url')).toHaveText(/\/api\/mcp$/);
  const connected = page.getByRole('list', { name: 'Assistants connectés' });
  await expect(connected.getByText('Claude')).toBeVisible();

  // Its token does not open the REST API.
  const direct = await request.get('/api/workspaces', {
    headers: { authorization: `Bearer ${access_token}` },
  });
  expect(direct.status()).toBe(403);

  // Rights of the connection: pages read-only in this workspace.
  await connected.getByRole('button', { name: 'Droits' }).first().click();
  const rights = page.getByRole('dialog', { name: 'Droits de Claude' });
  await rights.getByLabel('Pages et dossiers').first().selectOption('read');
  await rights.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByText('Droits enregistrés')).toBeVisible();
  await expect(rights).toBeHidden();
  await connected.getByRole('button', { name: 'Droits' }).first().click();
  await expect(rights.getByLabel('Pages et dossiers').first()).toHaveValue('read');
  await page.keyboard.press('Escape');
  const denied = await call('create_page', { workspace_id: ws, title: 'Refusée' });
  expect(denied.isError).toBe(true);
  expect(denied.text).toContain('d’écrire dans les pages');
  expect(await tool('read_page', { page_id: created.id })).toContain('Ajouté par Claude');

  await connected.getByRole('button', { name: 'Déconnecter' }).first().click();
  await expect(page.getByText('Aucun assistant connecté.')).toBeVisible();
  const refused = await request.post('/api/mcp', {
    headers: {
      authorization: `Bearer ${access_token}`,
      accept: 'application/json, text/event-stream',
    },
    data: { jsonrpc: '2.0', id: 99, method: 'tools/list' },
  });
  expect(refused.status()).toBe(401);
});
