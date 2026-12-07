import { expect, test, type Browser, type Page } from '@playwright/test';

const alice = { email: 'alice@example.com', password: 'motdepasse-solide-42' };
const claire = { email: 'client@example.com', password: 'motdepasse-client-1' }; // guest (04)

async function login(page: Page, who = alice) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(who.email);
  await page.getByLabel('Mot de passe').fill(who.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

async function openPage(page: Page, title: string) {
  await page.locator('aside').getByRole('link', { name: title }).first().click();
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue(title);
  await expect(page.locator('.novio-editor [contenteditable]').first()).toBeVisible();
}

async function newContext(browser: Browser) {
  return (
    await browser.newContext({ locale: 'fr-FR', viewport: { width: 1440, height: 900 } })
  ).newPage();
}

test.use({ viewport: { width: 1440, height: 900 } });

test.describe.serial('phase 3', () => {
  test('présence et commentaires en temps réel', async ({ page, browser }) => {
    await login(page);
    await openPage(page, 'Dossier client');
    const guest = await newContext(browser);
    await login(guest, claire);
    await openPage(guest, 'Dossier client');

    // Each one sees the other in the header.
    await expect(page.getByTestId('presence').getByLabel('Claire Client')).toBeVisible({
      timeout: 10_000,
    });
    await expect(guest.getByTestId('presence').getByLabel('Alice Martin')).toBeVisible();

    // Alice comments a word.
    await page
      .locator('.novio-editor p', { hasText: 'Contenu confidentiel' })
      .getByText('confidentiel')
      .dblclick();
    await page.getByRole('button', { name: 'Ajouter un commentaire' }).click();
    // The composer is a small editor (its placeholder is a CSS pseudo-element, not text).
    await page
      .locator(
        '.bn-thread-composer [contenteditable="true"], .bn-comment-editor [contenteditable="true"]',
      )
      .first()
      .click();
    await page.keyboard.type('À valider avec le client');
    await page.keyboard.press('Enter');

    // The guest opens the comments panel and sees it live.
    await guest.getByRole('button', { name: 'Afficher les commentaires' }).click();
    await expect(guest.locator('.novio-comments')).toContainText('À valider avec le client', {
      timeout: 10_000,
    });
    await guest.context().close();
  });

  test('historique des versions : restaurer une version antérieure', async ({ page }) => {
    await login(page);
    await openPage(page, 'Notes de réunion');
    await page.locator('.novio-editor [contenteditable="true"]').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Ligne à annuler');
    await page.waitForTimeout(500);

    await page.locator('header').getByRole('button', { name: 'Options' }).click();
    await page.getByRole('menuitem', { name: 'Historique des versions' }).click();
    const dialog = page.getByRole('dialog');
    const versions = dialog
      .getByRole('list', { name: 'Historique des versions' })
      .getByRole('button');
    await expect(versions.first()).toBeVisible();
    await versions.last().click();
    await expect(dialog.getByTestId('static-viewer')).toContainText('Ordre du jour');
    await expect(dialog.getByTestId('static-viewer')).not.toContainText('Ligne à annuler');
    await dialog.getByRole('button', { name: 'Restaurer cette version' }).click();

    await expect(page.getByText('Version restaurée')).toBeVisible();
    await expect(page.locator('.novio-editor')).not.toContainText('Ligne à annuler', {
      timeout: 10_000,
    });
    await expect(page.locator('.novio-editor')).toContainText('Ordre du jour');
  });

  test('partage public en lecture seule, puis dépublication', async ({ page, browser }) => {
    await login(page);
    await openPage(page, 'Dossier parent');
    await page.getByRole('button', { name: 'Partager' }).click();
    await page.getByRole('button', { name: 'Publier' }).click();
    const url = await page.getByTestId('public-link').textContent();
    expect(url).toContain('/s/');
    const path = new URL(url!).pathname;

    const visitor = await newContext(browser);
    await visitor.goto(path);
    await expect(visitor.getByRole('heading', { name: 'Dossier parent', level: 1 })).toBeVisible();
    await expect(visitor.locator('aside')).toHaveCount(0);
    await expect(visitor.getByText('Publié avec Novio')).toBeVisible();
    // Sub-pages are listed and reachable.
    await visitor.getByRole('link', { name: 'Page à ranger' }).click();
    await expect(visitor.getByRole('heading', { name: 'Page à ranger', level: 1 })).toBeVisible();
    await expect(visitor.locator('[contenteditable="true"]')).toHaveCount(0);

    await page.getByRole('button', { name: 'Dépublier' }).click();
    await visitor.goto(path);
    await expect(
      visitor.getByText("Ce lien n'existe pas ou la page n'est plus partagée."),
    ).toBeVisible();
    await visitor.context().close();
  });
});
