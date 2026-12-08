import { expect, test, type Page } from '@playwright/test';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(admin.email);
  await page.getByLabel('Mot de passe').fill(admin.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

const editor = (page: Page) => page.locator('.novio-editor [contenteditable]').first();
const syncState = (page: Page) => page.getByTestId('sync-indicator');

test('PWA : manifeste et service worker', async ({ page }) => {
  await page.goto('/login');
  const manifest = await page.evaluate(async () => {
    const href = document.querySelector('link[rel="manifest"]')?.getAttribute('href');
    return href ? ((await (await fetch(href)).json()) as { name: string; display: string }) : null;
  });
  expect(manifest).toMatchObject({ name: 'Novio', display: 'standalone' });
  await page.evaluate(() => navigator.serviceWorker.ready);
});

test('lecture et modification hors ligne, synchronisation au retour', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await login(page);
  // The service worker takes control of the page once installed.
  await page.evaluate(() => navigator.serviceWorker.ready);
  const before = page.url();
  await page.locator('aside').getByRole('button', { name: 'Nouvelle page' }).click();
  await expect(page).not.toHaveURL(before);
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('');
  await page.getByRole('textbox', { name: 'Sans titre' }).fill('Carnet de voyage');
  await editor(page).click();
  await page.keyboard.type('Billets dans la poche avant');
  await expect(editor(page)).toContainText('Billets dans la poche avant');
  await expect(page.locator('aside').getByRole('link', { name: 'Carnet de voyage' })).toBeVisible();
  const url = page.url();
  // Reload while online so the responses go through the service worker (and are cached).
  await page.waitForTimeout(1000);
  await page.reload();
  await expect(editor(page)).toContainText('Billets dans la poche avant');
  await expect(syncState(page)).toHaveAttribute('data-state', 'synced');

  await page.context().setOffline(true);
  await page.reload();
  await expect(page.getByRole('status').getByText(/Hors ligne/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Carnet de voyage');
  await expect(editor(page)).toContainText('Billets dans la poche avant');
  await expect(page.locator('aside').getByRole('link', { name: 'Carnet de voyage' })).toBeVisible();

  // Edit while offline: kept locally, sent once the connection is back.
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Écrit dans le train');
  await expect(syncState(page)).toHaveAttribute('data-state', 'offline');
  await syncState(page).click();
  await expect(page.getByText('Modifications de la page en attente d’envoi')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.context().setOffline(false);
  await expect(page.getByRole('status').getByText(/Hors ligne/)).toBeHidden();
  // Back online: reconnected at once and the offline edit acknowledged by the server.
  await expect(syncState(page)).toHaveAttribute('data-state', 'synced', { timeout: 15_000 });

  const other = await (await browser.newContext({ locale: 'fr-FR' })).newPage();
  await login(other);
  await expect
    .poll(
      async () => {
        await other.goto(url);
        return editor(other)
          .textContent({ timeout: 5000 })
          .catch(() => '');
      },
      { timeout: 45_000, intervals: [2000] },
    )
    .toContain('Écrit dans le train');
  await other.context().close();
});

test('page vide ouverte une fois : modifiable hors ligne', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const before = page.url();
  await page.locator('aside').getByRole('button', { name: 'Nouvelle page' }).click();
  await expect(page).not.toHaveURL(before);
  await expect(editor(page)).toBeVisible();
  const url = page.url();
  await page.waitForTimeout(1000);
  await page.reload();
  await expect(editor(page)).toBeVisible();

  await page.context().setOffline(true);
  await page.reload();
  await expect(page.getByRole('status').getByText(/Hors ligne/)).toBeVisible();
  await expect(page.getByText(/pas disponible hors ligne/)).toBeHidden();
  await page.getByRole('textbox', { name: 'Sans titre' }).fill('Idées du train');
  await editor(page).click();
  await page.keyboard.type('Première ligne hors ligne');
  await page.waitForTimeout(1500);
  await page.context().setOffline(false);
  await expect(page.getByRole('status').getByText(/Hors ligne/)).toBeHidden();

  const other = await (await browser.newContext({ locale: 'fr-FR' })).newPage();
  await login(other);
  await expect
    .poll(
      async () => {
        await other.goto(url);
        const text = await editor(other)
          .textContent({ timeout: 5000 })
          .catch(() => '');
        const title = await other
          .getByRole('textbox', { name: 'Sans titre' })
          .inputValue({ timeout: 5000 })
          .catch(() => '');
        return `${title}|${text}`;
      },
      { timeout: 45_000, intervals: [2000] },
    )
    .toMatch(/^Idées du train\|Première ligne hors ligne/);
  await other.context().close();
});

test('favori jamais affiché sur cet appareil : disponible hors ligne', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  // Written from another device, marked as favorite there.
  const other = await (await browser.newContext({ locale: 'fr-FR' })).newPage();
  await login(other);
  const before = other.url();
  await other.locator('aside').getByRole('button', { name: 'Nouvelle page' }).click();
  await expect(other).not.toHaveURL(before);
  await other.getByRole('textbox', { name: 'Sans titre' }).fill('Liste de courses');
  await editor(other).click();
  await other.keyboard.type('Pain et fromage');
  await other.getByRole('button', { name: 'Ajouter aux favoris' }).click();
  await expect(other.getByRole('button', { name: 'Retirer des favoris' })).toBeVisible();
  await other.waitForTimeout(2500);
  await other.context().close();

  await login(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(
    page.locator('aside').getByRole('link', { name: 'Liste de courses' }).first(),
  ).toBeVisible();
  await page.waitForTimeout(4000); // kept in the background
  await page.context().setOffline(true);
  await page.reload();
  await expect(page.getByRole('status').getByText(/Hors ligne/)).toBeVisible();
  await page.locator('aside').getByRole('link', { name: 'Liste de courses' }).first().click();
  await expect(editor(page)).toContainText('Pain et fromage');
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(', beurre');
  await expect(editor(page)).toContainText('Pain et fromage, beurre');
  await page.context().setOffline(false);
});
