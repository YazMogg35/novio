// The editor embedded in the mobile app (apps/web/dist-embed/embed.html), driven like the native
// side does: init message, access tokens on request, Yjs state saved by "the app".
import { readFileSync } from 'node:fs';
import { expect, test, type APIRequestContext } from '@playwright/test';
import type { EmbedToNative, NativeToEmbed, User, Workspace } from '@novio/shared';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };
const embedHtml = readFileSync(
  new URL('../../apps/web/dist-embed/embed.html', import.meta.url),
  'utf8',
);

async function nativeLogin(request: APIRequestContext) {
  const res = await request.post('/api/auth/login', {
    data: { ...admin, device: { name: 'Pixel de test', type: 'android' } },
  });
  expect(res.ok()).toBeTruthy();
  const body = (await res.json()) as { accessToken: string; refreshToken?: string };
  expect(body.refreshToken).toBeTruthy(); // native clients get the refresh token in the body
  const headers = { authorization: `Bearer ${body.accessToken}` };
  const user = (await (await request.get('/api/me', { headers })).json()) as User;
  const [workspace] = (await (
    await request.get('/api/workspaces', { headers })
  ).json()) as Workspace[];
  return { token: body.accessToken, headers, user, workspace: workspace! };
}

// A response fulfilled by page.route() is not tied to the local server's address space: Chromium's
// local network checks would then block the WebSocket to localhost.
test.use({ launchOptions: { args: ['--disable-features=LocalNetworkAccessChecks'] } });

test('éditeur embarqué : pont natif, partage de texte et sauvegarde locale', async ({
  page,
  request,
}) => {
  const { token, headers, user, workspace } = await nativeLogin(request);

  // Note created from the share sheet: Markdown content converted by the server.
  const created = await request.post(`/api/workspaces/${workspace.id}/pages`, {
    headers,
    data: {
      title: 'Partagé depuis le téléphone',
      markdown: 'Lien : https://example.com\n\n- un\n- deux',
    },
  });
  expect(created.ok()).toBeTruthy();
  const pageId = ((await created.json()) as { id: string }).id;

  // Same origin as the server, like the WebView's baseUrl.
  await page.route('**/__mobile-embed', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: embedHtml }),
  );
  const received: EmbedToNative[] = [];
  const send = (message: NativeToEmbed) =>
    page.evaluate(
      (m) => (window as unknown as { __novioReceive(m: unknown): void }).__novioReceive(m),
      message,
    );
  await page.exposeFunction('__nativePostMessage', (raw: string) => {
    const message = JSON.parse(raw) as EmbedToNative;
    received.push(message);
    if (message.type === 'ready') {
      void send({
        type: 'init',
        pageId,
        workspaceId: workspace.id,
        title: 'Partagé depuis le téléphone',
        readOnly: false,
        theme: 'dark',
        locale: 'fr-FR',
        user,
        state: null,
        online: true,
      });
    }
    if (message.type === 'token-request')
      void send({ type: 'token', requestId: message.requestId, token });
  });
  await page.addInitScript(() => {
    (window as unknown as { ReactNativeWebView: unknown }).ReactNativeWebView = {
      postMessage: (m: string) =>
        (window as unknown as { __nativePostMessage(m: string): void }).__nativePostMessage(m),
    };
  });
  // The file carries its own security policy (no web server headers in the app): nothing the
  // editor needs may be blocked by it.
  expect(embedHtml).toContain('http-equiv="Content-Security-Policy"');
  const blocked: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) blocked.push(m.text());
  });
  await page.goto('/__mobile-embed');

  const editor = page.locator('.novio-editor [contenteditable]').first();
  await expect(editor).toContainText('Lien : https://example.com');
  await expect(
    page.locator('.novio-editor li, .novio-editor [data-content-type="bulletListItem"]').first(),
  ).toContainText('un');
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue(
    'Partagé depuis le téléphone',
  );
  await expect(page.locator('html')).toHaveClass(/dark/);

  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Ajouté depuis le mobile');

  // The app receives the Yjs state to keep the page offline...
  await expect
    .poll(() => received.some((m) => m.type === 'state' && m.pageId === pageId))
    .toBe(true);
  expect(received.some((m) => m.type === 'status' && m.status === 'connected')).toBe(true);
  // ...and the edit reached the server.
  await expect
    .poll(
      async () => {
        const res = await request.get(`/api/workspaces/${workspace.id}/search?q=mobile`, {
          headers,
        });
        const body = (await res.json()) as { results?: { id: string }[] } | { id: string }[];
        const list = Array.isArray(body) ? body : (body.results ?? []);
        return list.some((r) => r.id === pageId);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  expect(blocked).toEqual([]);
});
