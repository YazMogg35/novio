// draw.io diagrams (block of a page), with the stand-in editor of e2e/mock-drawio: insert, save,
// search, open again, move, delete, and what other people and visitors see.
import {
  expect,
  test,
  type APIRequestContext,
  type ConsoleMessage,
  type Page,
} from '@playwright/test';
import type { Workspace } from '@novio/shared';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(admin.email);
  await page.getByLabel('Mot de passe').fill(admin.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

async function apiLogin(request: APIRequestContext) {
  const res = await request.post('/api/auth/login', {
    data: { ...admin, device: { name: 'e2e', type: 'android' } },
  });
  const { accessToken } = (await res.json()) as { accessToken: string };
  const headers = { authorization: `Bearer ${accessToken}` };
  const [workspace] = (await (
    await request.get('/api/workspaces', { headers })
  ).json()) as Workspace[];
  return { headers, workspace: workspace! };
}

/** Errors of the page, Content-Security-Policy violations included. */
function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m: ConsoleMessage) => {
    if (m.type() === 'error' && /Content Security Policy|Refused to/i.test(m.text()))
      errors.push(m.text());
  });
  return errors;
}

const overlay = (page: Page) => page.locator('.novio-drawio-editor');
const drawio = (page: Page) => page.frameLocator('.novio-drawio-editor iframe');
const diagram = (page: Page) => page.locator('.novio-drawio-image');
/** Blocks of the page, top to bottom: their text, or "SCHEMA" for a diagram. */
const order = (page: Page) =>
  page
    .locator('.bn-block-group > .bn-block-outer')
    .evaluateAll((blocks) =>
      blocks.map((b) =>
        b.querySelector('.novio-drawio') ? 'SCHEMA' : (b.textContent ?? '').trim(),
      ),
    );

/** Press, move step by step, release: what a person does (the drag handle is not used). */
async function dragBelow(page: Page, from: ReturnType<Page['locator']>, target: string) {
  const a = (await from.boundingBox())!;
  const t = (await page.locator('.bn-block-outer', { hasText: target }).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 5, a.y + a.height / 2 + 5, { steps: 5 });
  await page.mouse.move(t.x + 60, t.y + t.height * 0.85, { steps: 25 });
  await page.mouse.up();
}

test.describe.serial('schémas draw.io', () => {
  let pageUrl = '';

  test('insérer un schéma, l’enregistrer, le retrouver par la recherche', async ({
    page,
    request,
  }) => {
    const errors = collectErrors(page);
    await login(page);
    const priv = page.locator('aside').getByText('Privé', { exact: true }).locator('..');
    await priv.hover();
    await priv.getByRole('button', { name: 'Ajouter une page ou un dossier' }).click();
    await page.getByRole('menuitem', { name: 'Nouvelle page' }).click();
    await page.getByRole('textbox', { name: 'Sans titre' }).fill('Réseau du bureau');
    await page.locator('.bn-editor').click();
    await page.keyboard.type('Introduction');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Conclusion');
    await page.locator('.bn-block-outer', { hasText: 'Introduction' }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/drawio');
    // One group heading per group of the menu.
    await expect(
      page.locator('.bn-suggestion-menu-label', { hasText: 'Blocs de base' }),
    ).toHaveCount(1);
    await page.keyboard.press('Enter');

    // Opened at once, empty; a shape, then "save and exit".
    await expect(overlay(page)).toBeVisible();
    await expect(drawio(page).locator('#loaded')).toHaveText('vide');
    await drawio(page).getByRole('button', { name: 'Ajouter « Serveur web »' }).click();
    await drawio(page).getByRole('button', { name: 'Enregistrer et quitter' }).click();
    await expect(overlay(page)).toHaveCount(0);
    await expect(diagram(page).locator('img')).toBeVisible();
    expect(
      await diagram(page)
        .locator('img')
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    ).toBe(8);
    expect(await order(page)).toEqual(['Introduction', 'SCHEMA', 'Conclusion']);
    pageUrl = page.url();

    // Its texts: searchable, and in the Markdown read by the AI connector.
    const pageId = pageUrl.split('/p/')[1]!;
    const { headers, workspace } = await apiLogin(request);
    await expect
      .poll(
        async () => {
          const res = await request.get(`/api/pages/${pageId}/markdown`, { headers });
          return ((await res.json()) as { markdown: string }).markdown;
        },
        { timeout: 20_000 },
      )
      .toContain('Schéma draw.io : Serveur web');
    const found = await request.get(
      `/api/workspaces/${workspace.id}/search?q=${encodeURIComponent('serveur web')}`,
      { headers },
    );
    const body = (await found.json()) as { results?: { id: string }[] } | { id: string }[];
    const results = Array.isArray(body) ? body : (body.results ?? []);
    expect(results.map((r) => r.id)).toContain(pageId);
    expect(errors).toEqual([]);
  });

  test('un clic sélectionne, un double-clic ouvre, glisser déplace', async ({ page }) => {
    await login(page);
    await page.goto(pageUrl);
    await expect(diagram(page).locator('img')).toBeVisible();

    // Single click: selected, not opened.
    await diagram(page).click();
    await page.waitForTimeout(500);
    await expect(overlay(page)).toHaveCount(0);

    // Double click: opened with the saved diagram (the picture holds it).
    await diagram(page).dblclick();
    await expect(drawio(page).locator('#loaded')).toHaveText(/^image \d+/);
    await drawio(page).getByRole('button', { name: 'Quitter', exact: true }).click();
    await expect(overlay(page)).toHaveCount(0);

    // Press and drag: moved, not copied, and kept so.
    await dragBelow(page, diagram(page).locator('img'), 'Conclusion');
    await expect.poll(() => order(page)).toEqual(['Introduction', 'Conclusion', 'SCHEMA']);
    await page.waitForTimeout(3000);
    await page.reload();
    await expect(diagram(page).locator('img')).toBeVisible();
    expect(await order(page)).toEqual(['Introduction', 'Conclusion', 'SCHEMA']);

    // Selected by a click, removed with the keyboard, back with undo.
    await diagram(page).click();
    await page.keyboard.press('Backspace');
    await expect.poll(() => order(page)).toEqual(['Introduction', 'Conclusion']);
    await page.keyboard.press('Control+z');
    await expect.poll(() => order(page)).toEqual(['Introduction', 'Conclusion', 'SCHEMA']);
  });

  test('un nouveau schéma ne s’ouvre que chez la personne qui l’insère', async ({
    page,
    browser,
  }) => {
    await login(page);
    await page.goto(pageUrl);
    const other = await (await browser.newContext({ locale: 'fr-FR' })).newPage();
    await login(other);
    await other.goto(pageUrl);
    await expect(diagram(other).locator('img')).toBeVisible();

    await page.locator('.bn-block-outer', { hasText: 'Introduction' }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/drawio');
    await page.keyboard.press('Enter');
    await expect(overlay(page)).toBeVisible();
    // The other person sees the new (empty) diagram, without draw.io opening on their screen.
    await expect(other.locator('.novio-drawio-empty')).toBeVisible();
    await other.waitForTimeout(1500);
    await expect(overlay(other)).toHaveCount(0);

    // Closed without saving: an empty diagram stays, and does not open by itself on reload.
    await page.getByRole('button', { name: 'Fermer' }).click();
    await expect(overlay(page)).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.novio-drawio-empty')).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(overlay(page)).toHaveCount(0);
    await other.context().close();
  });

  test('page publique : le schéma en image, sans modification possible', async ({
    page,
    browser,
  }) => {
    await login(page);
    await page.goto(pageUrl);
    await page.getByRole('button', { name: 'Partager' }).click();
    await page.getByRole('button', { name: 'Publier' }).click();
    const link = (await page.getByTestId('public-link').textContent())!;

    const visitor = await (await browser.newContext({ locale: 'fr-FR' })).newPage();
    const errors = collectErrors(visitor);
    await visitor.goto(new URL(link).pathname);
    const image = diagram(visitor).locator('img');
    await expect(image).toBeVisible();
    // Marked as not editable for the visitor: a double click (forced) opens nothing.
    await image.dblclick({ force: true });
    await visitor.waitForTimeout(500);
    await expect(overlay(visitor)).toHaveCount(0);
    expect(errors).toEqual([]);
    await visitor.context().close();
  });
});
