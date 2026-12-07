import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const alice = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(alice.email);
  await page.getByLabel('Mot de passe').fill(alice.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

const md = (name: string, text: string) => ({
  name,
  mimeType: 'text/markdown',
  buffer: Buffer.from(text),
});

test.describe.serial('import / export Markdown', () => {
  test('importer des fichiers Markdown liés entre eux', async ({ page }) => {
    await login(page);
    await page.locator('aside').getByRole('button', { name: 'Importer' }).click();
    await page
      .getByTestId('import-input')
      .setInputFiles([
        md(
          'Recette des crêpes.md',
          '---\nportions: 4\ntags: [dessert, facile]\n---\n# Recette des crêpes\n\n- 250 g de farine\n- [ ] Faire chauffer la poêle\n\nVoir aussi [[Pâte à pizza]].',
        ),
        md('Pâte à pizza.md', 'Une pâte **maison**.'),
      ]);
    await expect(page.getByText('2 fichiers sélectionnés')).toBeVisible();
    await page.getByRole('button', { name: 'Importer', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Import terminé', { timeout: 30_000 });
    await expect(page.getByRole('status')).toContainText('2 page(s) créée(s)');

    await page.getByRole('link', { name: 'Ouvrir « Recette des crêpes »' }).click();
    await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue(
      'Recette des crêpes',
    );
    const properties = page.getByRole('region', { name: 'Propriétés' });
    await expect(properties).toContainText('portions');
    await expect(properties).toContainText('dessert, facile');
    const editor = page.locator('.novio-editor');
    await expect(editor.locator('[data-content-type="checkListItem"]')).toContainText(
      'Faire chauffer la poêle',
    );
    await editor.locator('a.novio-mention', { hasText: 'Pâte à pizza' }).click();
    await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Pâte à pizza');
  });

  test('exporter une page en Markdown et télécharger l’archive', async ({ page }) => {
    await login(page);
    await page.locator('aside').getByRole('link', { name: 'Recette des crêpes' }).click();
    await page.locator('header').getByRole('button', { name: 'Options' }).click();
    await page.getByRole('menuitem', { name: 'Exporter en Markdown' }).click();
    await page.getByRole('button', { name: 'Exporter', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Archive prête', { timeout: 30_000 });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Télécharger/ }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('Recette des crêpes.zip');
    const bytes = readFileSync((await download.path())!);
    expect(bytes.subarray(0, 2).toString()).toBe('PK'); // zip signature
    expect(bytes.toString('latin1')).toContain('Recette des cr'); // file name inside the archive
  });
});
