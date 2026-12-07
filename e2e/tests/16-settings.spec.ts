import { expect, test, type Page } from '@playwright/test';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(admin.email);
  await page.getByLabel('Mot de passe').fill(admin.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

test('paramètres : éditeur, raccourcis, stockage, espaces archivés', async ({ page }) => {
  await login(page);
  await page.locator('aside').first().getByRole('link', { name: 'Paramètres' }).click();

  // Editor preferences apply to the pages.
  await page.getByRole('link', { name: 'Éditeur' }).click();
  await page.getByRole('radio', { name: /Serif/ }).click();
  await expect(page.getByRole('radio', { name: /Serif/ })).toHaveAttribute('aria-checked', 'true');
  await page.getByLabel('Correcteur orthographique').uncheck();

  await page.getByRole('link', { name: 'Raccourcis clavier' }).click();
  await expect(page.getByText('Recherche rapide')).toBeVisible();

  // Storage of the workspace.
  await page.getByRole('link', { name: 'Espace de travail' }).click();
  await expect(page.getByTestId('storage-total')).toContainText('utilisés');

  // Archive the workspace, then restore it from "Archived workspaces".
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Archiver l’espace' }).click();
  await expect(page.getByText('Espace archivé', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Espaces archivés' }).click();
  await page.getByRole('button', { name: 'Désarchiver' }).click();
  await expect(page.getByText('Aucun espace archivé.')).toBeVisible();

  // Back to a page: serif font and no spell checking.
  await page.getByRole('link', { name: 'Retour' }).click();
  await page.locator('aside').first().getByRole('button', { name: 'Nouvelle page' }).click();
  const editor = page.getByTestId('page-editor');
  await expect(editor).toHaveAttribute('data-font', 'serif');
  await expect(editor.locator('[contenteditable]').first()).toHaveAttribute('spellcheck', 'false');
});
