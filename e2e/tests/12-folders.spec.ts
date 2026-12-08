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

test('bouton + : nouveau dossier, puis tri alphabétique activable par dossier', async ({
  page,
}) => {
  await login(page);
  const sidebar = page.locator('aside');
  const priv = sidebar.getByText('Privé', { exact: true }).locator('..');
  await priv.hover();
  const before = page.url();
  await priv.getByRole('button', { name: 'Ajouter une page ou un dossier' }).click();
  await page.getByRole('menuitem', { name: 'Nouveau dossier' }).click();
  await expect(page).not.toHaveURL(before);
  await page.getByRole('textbox', { name: 'Sans titre' }).fill('Classeur alphabétique');
  const folder = page.getByTestId('folder-view');
  await expect(folder).toBeVisible();
  const folderUrl = page.url();

  const names = ['Zèbre', 'âne', 'Chapitre 10', 'Chapitre 2'];
  for (const name of names) {
    await folder.getByRole('button', { name: 'Nouvelle note' }).click();
    await expect(page).not.toHaveURL(folderUrl);
    await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('');
    await page.getByRole('textbox', { name: 'Sans titre' }).fill(name);
    await expect(sidebar.getByRole('link', { name, exact: true })).toBeVisible();
    await page.locator('header nav').getByRole('link', { name: 'Classeur alphabétique' }).click();
  }
  const order = (scope: typeof folder) =>
    scope
      .getByRole('link')
      .filter({ hasText: /^(Zèbre|âne|Chapitre 10|Chapitre 2)/ })
      .allInnerTexts()
      .then((texts) => texts.map((t) => t.split('\n')[0]!.trim()));
  await expect.poll(() => order(folder)).toEqual(names);

  await folder.getByRole('button', { name: 'Trier par ordre alphabétique' }).click();
  const sorted = ['âne', 'Chapitre 2', 'Chapitre 10', 'Zèbre'];
  await expect.poll(() => order(folder)).toEqual(sorted);
  await page.reload();
  await expect.poll(() => order(folder)).toEqual(sorted);
  await expect.poll(() => order(sidebar)).toEqual(sorted);

  // Back to the manual order from the folder's menu in the sidebar.
  const row = sidebar
    .getByRole('link', { name: 'Classeur alphabétique', exact: true })
    .locator('..');
  await row.hover();
  await row.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: 'Revenir à l’ordre manuel' }).click();
  await expect.poll(() => order(folder)).toEqual(names);
});
