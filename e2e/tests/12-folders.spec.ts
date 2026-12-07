import { expect, test, type Page } from '@playwright/test';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(admin.email);
  await page.getByLabel('Mot de passe').fill(admin.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

test('dossiers : créer, remplir, sous-dossier, déplacer une note dedans', async ({ page }) => {
  await login(page);
  const sidebar = page.locator('aside');
  const before = page.url();
  await sidebar.getByRole('button', { name: 'Nouveau dossier' }).click();
  await expect(page).not.toHaveURL(before);
  await page.getByRole('textbox', { name: 'Sans titre' }).fill('Recettes');
  const folder = page.getByTestId('folder-view');
  await expect(folder).toContainText('Ce dossier est vide.');
  const folderUrl = page.url();

  // A note created from the folder lands inside it.
  await folder.getByRole('button', { name: 'Nouvelle note' }).click();
  await expect(page).not.toHaveURL(folderUrl);
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('');
  await page.getByRole('textbox', { name: 'Sans titre' }).fill('Tarte aux pommes');
  await expect(sidebar.getByRole('link', { name: 'Tarte aux pommes' })).toBeVisible();
  await page.locator('header nav').getByRole('link', { name: 'Recettes' }).click();
  await expect(folder.getByRole('link', { name: /Tarte aux pommes/ })).toBeVisible();

  // Sub-folder.
  await folder.getByRole('button', { name: 'Nouveau dossier' }).click();
  await expect(page).not.toHaveURL(folderUrl);
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('');
  await page.getByRole('textbox', { name: 'Sans titre' }).fill('Desserts');
  await expect(sidebar.getByRole('link', { name: 'Desserts' })).toBeVisible();
  await page.locator('header nav').getByRole('link', { name: 'Recettes' }).click();
  await expect(folder.getByRole('link', { name: /Desserts/ })).toContainText('0 élément');

  // An existing note moved into the folder with "Déplacer vers…".
  const recettesUrl = page.url();
  await sidebar.getByRole('button', { name: 'Nouvelle page' }).click();
  await expect(page).not.toHaveURL(recettesUrl);
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('');
  await page.getByRole('textbox', { name: 'Sans titre' }).fill('Crêpes');
  await expect(sidebar.getByRole('link', { name: 'Crêpes' })).toBeVisible();
  await page.locator('header').getByRole('button', { name: 'Options' }).click();
  await page.getByRole('menuitem', { name: 'Déplacer vers…' }).click();
  await page
    .getByRole('dialog')
    .getByRole('option', { name: /Desserts/ })
    .click();
  await expect(page.locator('header nav')).toContainText('Desserts');

  // The folder view and the sidebar show the new contents.
  await page.locator('header nav').getByRole('link', { name: 'Desserts' }).click();
  await expect(page.getByTestId('folder-view').getByRole('link', { name: /Crêpes/ })).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('folder-view').getByRole('link', { name: /Crêpes/ })).toBeVisible();
});
