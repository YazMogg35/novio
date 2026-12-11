// Whiteboards (Excalidraw): creation from the "+" menu, drawing saved through the collaboration
// server, public page (read-only) and the version embedded in the mobile app.
import { readFileSync } from 'node:fs';
import {
  expect,
  test,
  type APIRequestContext,
  type ConsoleMessage,
  type Page,
} from '@playwright/test';
import type { EmbedToNative, NativeToEmbed, User, Workspace } from '@novio/shared';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(admin.email);
  await page.getByLabel('Mot de passe').fill(admin.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

/** Errors of the page, Content-Security-Policy violations included (the CSP blocks any CDN). */
function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m: ConsoleMessage) => {
    if (m.type() === 'error' && /Content Security Policy|Refused to/i.test(m.text()))
      errors.push(m.text());
  });
  return errors;
}

const board = (page: Page) => page.getByTestId('whiteboard');
/** An 8×8 PNG. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOQSzmBFTEMLQkAEihSgcW67YAAAAAASUVORK5CYII=';

// The mobile version is a response fulfilled by page.route(), not tied to the local server's
// address space: Chromium's local network checks would then block the WebSocket to localhost.
test.use({ launchOptions: { args: ['--disable-features=LocalNetworkAccessChecks'] } });

async function apiLogin(request: APIRequestContext) {
  const res = await request.post('/api/auth/login', {
    data: { ...admin, device: { name: 'Pixel de test', type: 'android' } },
  });
  expect(res.ok()).toBeTruthy();
  const { accessToken } = (await res.json()) as { accessToken: string };
  const headers = { authorization: `Bearer ${accessToken}` };
  const user = (await (await request.get('/api/me', { headers })).json()) as User;
  const [workspace] = (await (
    await request.get('/api/workspaces', { headers })
  ).json()) as Workspace[];
  return { token: accessToken, headers, user, workspace: workspace! };
}

test.describe.serial('tableaux blancs', () => {
  let boardUrl = '';

  test('créer un tableau blanc depuis le bouton +, y écrire, retrouvé par le serveur', async ({
    page,
    request,
  }) => {
    const errors = collectErrors(page);
    await login(page);
    const priv = page.locator('aside').getByText('Privé', { exact: true }).locator('..');
    await priv.hover();
    await priv.getByRole('button', { name: 'Ajouter une page ou un dossier' }).click();
    await page.getByRole('menuitem', { name: 'Nouveau tableau blanc' }).click();
    await page.getByRole('textbox', { name: 'Sans titre' }).fill('Atelier produit');
    await expect(board(page).locator('canvas').first()).toBeVisible({ timeout: 30_000 });
    boardUrl = page.url();

    // A rectangle, then a text.
    await page.getByTestId('toolbar-rectangle').click({ force: true });
    const box = (await board(page).boundingBox())!;
    const at = (x: number, y: number) => ({ x: box.x + box.width * x, y: box.y + box.height * y });
    let p = at(0.45, 0.35);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    p = at(0.65, 0.5);
    await page.mouse.move(p.x, p.y, { steps: 10 });
    await page.mouse.up();
    await page.getByTestId('toolbar-text').click({ force: true });
    p = at(0.45, 0.7);
    await page.mouse.click(p.x, p.y);
    await page.keyboard.type('Feuille de route 2027');
    await page.keyboard.press('Escape');

    // Saved by the collaboration server: the text is searchable and readable as Markdown.
    const pageId = boardUrl.split('/p/')[1]!;
    const { headers } = await apiLogin(request);
    await expect
      .poll(
        async () => {
          const res = await request.get(`/api/pages/${pageId}/markdown`, { headers });
          return res.ok() ? ((await res.json()) as { markdown: string }).markdown : '';
        },
        { timeout: 20_000 },
      )
      .toContain('Feuille de route 2027');
    await expect(
      page.locator('aside').getByRole('link', { name: 'Atelier produit' }),
    ).toBeVisible();

    // A pasted image is stored in Novio (seen by everyone, kept after a reload).
    const { workspace } = await apiLogin(request);
    await page.evaluate((png) => {
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], 'plan.png', { type: 'image/png' }));
      document.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, PNG);
    await expect
      .poll(
        async () => {
          const res = await request.get(`/api/workspaces/${workspace.id}/storage`, { headers });
          const usage = (await res.json()) as { largest: { filename: string; pageId: string }[] };
          return usage.largest.some((f) => f.filename === 'dessin.png' && f.pageId === pageId);
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // Version history: the drawing previewed read-only.
    await page.locator('header').getByRole('button', { name: 'Options' }).click();
    await page.getByRole('menuitem', { name: 'Historique des versions' }).click();
    const dialog = page.getByRole('dialog', { name: 'Historique des versions' });
    await expect(dialog.getByTestId('whiteboard').locator('canvas').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(dialog.getByRole('button', { name: 'Restaurer cette version' })).toBeVisible();
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
  });

  test('page publique : le tableau en lecture seule, sans erreur', async ({ page, browser }) => {
    await login(page);
    await page.goto(boardUrl);
    await expect(board(page).locator('canvas').first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Partager' }).click();
    await page.getByRole('button', { name: 'Publier' }).click();
    const link = (await page.getByTestId('public-link').textContent())!;
    expect(link).toContain('/s/');

    const visitor = await (await browser.newContext({ locale: 'fr-FR' })).newPage();
    const errors = collectErrors(visitor);
    await visitor.goto(new URL(link).pathname);
    await expect(visitor.getByRole('heading', { name: 'Atelier produit' })).toBeVisible();
    await expect(board(visitor).locator('canvas').first()).toBeVisible({ timeout: 30_000 });
    // Read-only: no drawing tools.
    await expect(visitor.getByTestId('toolbar-rectangle')).toHaveCount(0);
    expect(errors).toEqual([]);
    await visitor.context().close();
  });
});

test.describe('app mobile', () => {
  test('tableau blanc embarqué : dessin envoyé au serveur et gardé par l’app', async ({
    page,
    request,
  }) => {
    const html = readFileSync(
      new URL('../../apps/web/dist-embed-whiteboard/embed-whiteboard.html', import.meta.url),
      'utf8',
    );
    // The app loads the file without the headers of the web server: it carries its own policy.
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("frame-src 'none'");
    const { token, headers, user, workspace } = await apiLogin(request);
    const created = await request.post(`/api/workspaces/${workspace.id}/pages`, {
      headers,
      data: { title: 'Croquis mobile', kind: 'whiteboard' },
    });
    const pageId = ((await created.json()) as { id: string }).id;

    // Same origin as the server, like the WebView's baseUrl.
    await page.route('**/__mobile-whiteboard', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: html }),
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
      if (message.type === 'ready')
        void send({
          type: 'init',
          pageId,
          workspaceId: workspace.id,
          title: 'Croquis mobile',
          readOnly: false,
          theme: 'light',
          locale: 'fr-FR',
          user,
          state: null,
          online: true,
          kind: 'whiteboard',
        });
      if (message.type === 'token-request')
        void send({ type: 'token', requestId: message.requestId, token });
    });
    await page.addInitScript(() => {
      (window as unknown as { ReactNativeWebView: unknown }).ReactNativeWebView = {
        postMessage: (m: string) =>
          (window as unknown as { __nativePostMessage(m: string): void }).__nativePostMessage(m),
      };
    });
    const errors = collectErrors(page);
    await page.goto('/__mobile-whiteboard');
    await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Croquis mobile');
    await expect(board(page).locator('canvas').first()).toBeVisible({ timeout: 30_000 });

    await page.getByTestId('toolbar-text').click({ force: true });
    const box = (await board(page).boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.type('Esquisse du salon');
    await page.keyboard.press('Escape');

    // The app keeps the drawing for offline use, and the server has it.
    await expect
      .poll(() => received.some((m) => m.type === 'state' && m.pageId === pageId))
      .toBe(true);
    // The drawing counts as content: the app keeps a new board that has one.
    await expect.poll(() => received.some((m) => m.type === 'empty')).toBe(true);
    await expect
      .poll(
        async () => {
          const res = await request.get(`/api/pages/${pageId}/markdown`, { headers });
          return ((await res.json()) as { markdown: string }).markdown;
        },
        { timeout: 20_000 },
      )
      .toContain('Esquisse du salon');
    expect(errors).toEqual([]);
  });
});
