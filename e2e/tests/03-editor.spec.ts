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
  await page.locator('aside').getByRole('button', { name: 'Nouvelle page' }).click();
  await expect(page).not.toHaveURL(before);
  await expect(page).toHaveURL(/\/p\//);
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('');
  await page.getByRole('textbox', { name: 'Sans titre' }).fill(title);
  await expect(page.locator('aside').getByRole('link', { name: title })).toBeVisible();
}

const editor = (page: Page) => page.locator('.novio-editor [contenteditable="true"]');

test.describe.serial('éditeur de blocs', () => {
  test('raccourcis Markdown, menu « / », encadré et persistance', async ({ page }) => {
    await login(page);
    await newPage(page, 'Notes de réunion');
    await page.getByRole('textbox', { name: 'Sans titre' }).press('Enter');
    await expect(editor(page)).toBeFocused();

    await page.keyboard.type('# Ordre du jour');
    await page.keyboard.press('Enter');
    await page.keyboard.type('- Budget zébrure');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('[] Envoyer le compte rendu');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/encadr');
    await expect(page.getByText('Mettre un texte en évidence')).toBeVisible();
    await page.keyboard.press('Enter');
    await page.keyboard.type('Attention aux délais');

    const doc = page.locator('.novio-editor');
    await expect(doc.locator('h1', { hasText: 'Ordre du jour' })).toBeVisible();
    await expect(
      doc.locator('[data-content-type="bulletListItem"]', { hasText: 'Budget zébrure' }),
    ).toBeVisible();
    await expect(
      doc.locator('[data-content-type="checkListItem"]', { hasText: 'Envoyer le compte rendu' }),
    ).toBeVisible();
    await expect(doc.locator('.novio-callout', { hasText: 'Attention aux délais' })).toBeVisible();

    // Content comes back from the collaboration server after a reload.
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.locator('.novio-editor h1', { hasText: 'Ordre du jour' })).toBeVisible();
    await expect(page.locator('.novio-callout', { hasText: 'Attention aux délais' })).toBeVisible();
  });

  test('lien vers une page avec « @ »', async ({ page }) => {
    await login(page);
    await newPage(page, 'Page cible');
    await newPage(page, 'Page source');
    await page.getByRole('textbox', { name: 'Sans titre' }).press('Enter');
    await page.keyboard.type('Voir @Page ci');
    await page.keyboard.press('Enter');
    const mention = page.locator('.novio-editor a.novio-mention', { hasText: 'Page cible' });
    await expect(mention).toBeVisible();
    await mention.click();
    await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Page cible');
  });

  test('recherche Ctrl+K dans le contenu, insensible aux accents', async ({ page }) => {
    await login(page);
    await page.keyboard.press('Control+k');
    const input = page.getByPlaceholder('Rechercher une page ou un contenu…');
    await expect(input).toBeVisible();
    // Indexing happens when the collaboration server stores the document (debounced).
    await expect
      .poll(
        async () => {
          await input.fill('');
          await input.fill('zebrure');
          return page.locator('[cmdk-item]', { hasText: 'Notes de réunion' }).count();
        },
        { timeout: 20_000, intervals: [1000] },
      )
      .toBe(1);
    await expect(page.locator('mark', { hasText: 'zébrure' })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Notes de réunion');
  });

  test('glisser-déposer dans l’arborescence', async ({ page }) => {
    await login(page);
    await newPage(page, 'Dossier parent');
    await newPage(page, 'Page à ranger');
    const sidebar = page.locator('aside');
    const source = sidebar.locator('[data-page-id]', { hasText: 'Page à ranger' });
    const target = sidebar.locator('[data-page-id]', { hasText: 'Dossier parent' });
    await source.dragTo(target, { targetPosition: { x: 60, y: 15 } });
    // Dropped inside: the parent expands and the breadcrumb of the moved page shows it.
    await sidebar.getByRole('link', { name: 'Page à ranger' }).click();
    await expect(page.getByRole('navigation', { name: "Fil d'Ariane" })).toContainText(
      'Dossier parent',
    );
  });

  test('flèches typographiques : -> devient →, annulable, pas dans le code', async ({ page }) => {
    await login(page);
    await newPage(page, 'Flèches');
    await editor(page).click();
    await page.keyboard.type(
      'Résilié -> supprimé, retour <- ici, aller-retour <-> là, donc => fin',
    );
    await expect(editor(page)).toContainText(
      'Résilié → supprimé, retour ← ici, aller-retour ↔ là, donc ⇒ fin',
    );
    // Backspace right after the conversion gives the typed text back.
    await page.keyboard.press('Enter');
    await page.keyboard.type('Tel quel ->');
    await page.keyboard.press('Backspace');
    await expect(editor(page)).toContainText('Tel quel ->');
    // Code block: left as typed.
    await page.keyboard.press('Enter');
    await page.keyboard.type('```');
    await page.keyboard.press('Space');
    await page.keyboard.type('x -> y');
    await expect(page.locator('.novio-editor pre')).toHaveText('x -> y');
  });
});
