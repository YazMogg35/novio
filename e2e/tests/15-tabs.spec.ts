import { expect, test, type Page } from '@playwright/test';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(admin.email);
  await page.getByLabel('Mot de passe').fill(admin.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

async function newPage(page: Page, title: string) {
  const before = page.url();
  await page.locator('aside').first().getByRole('button', { name: 'Nouvelle page' }).click();
  await expect(page).not.toHaveURL(before);
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('');
  await page.getByRole('textbox', { name: 'Sans titre' }).fill(title);
  await expect(page.locator('aside').first().getByRole('link', { name: title })).toBeVisible();
}

test('onglets et vue scindée', async ({ page }) => {
  await login(page);
  await newPage(page, 'Onglet A');
  await newPage(page, 'Onglet B');
  const bar = page.getByRole('tablist', { name: 'Onglets' });
  await expect(bar.getByRole('tab')).toHaveCount(1);
  await expect(bar.getByRole('tab', { selected: true })).toContainText('Onglet B');

  // "Onglet A" opened in a new tab from the sidebar menu.
  const row = page.locator('aside').first().getByRole('link', { name: 'Onglet A' }).locator('..');
  await row.hover();
  await row.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: 'Ouvrir dans un nouvel onglet' }).click();
  await expect(bar.getByRole('tab')).toHaveCount(2);
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Onglet A');
  await bar.getByRole('tab', { name: /Onglet B/ }).click();
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Onglet B');
  // Tabs are kept after a reload.
  await page.reload();
  await expect(bar.getByRole('tab')).toHaveCount(2);
  await bar.getByRole('button', { name: 'Fermer l’onglet « Onglet B »' }).click();
  await expect(bar.getByRole('tab')).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Onglet A');

  // Split view: "Onglet B" next to "Onglet A".
  const rowB = page.locator('aside').first().getByRole('link', { name: 'Onglet B' }).locator('..');
  await rowB.hover();
  await rowB.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: 'Ouvrir à côté' }).click();
  const split = page.getByTestId('split-view');
  await expect(split.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Onglet B');
  await expect(page.getByRole('textbox', { name: 'Sans titre' }).first()).toHaveValue('Onglet A');
  await split.getByRole('button', { name: 'Fermer la vue scindée' }).click();
  await expect(split).toHaveCount(0);
});
