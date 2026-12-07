import { expect, test, type Page } from '@playwright/test';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(admin.email);
  await page.getByLabel('Mot de passe').fill(admin.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

test('journal quotidien et sommaire de la page', async ({ page }) => {
  await login(page);
  const sidebar = page.locator('aside').first();
  await sidebar.getByRole('link', { name: 'Journal' }).click();
  const days = page.getByRole('tablist', { name: 'Journal' }).getByRole('tab');
  await expect(days).toHaveCount(7);
  await page.getByRole('button', { name: 'Créer la note du jour' }).click();
  const title = page.getByRole('textbox', { name: 'Sans titre' });
  await expect(title).not.toHaveValue('');
  const dayTitle = await title.inputValue();

  // Write in today's entry with two headings: the outline lists them.
  await page.locator('.novio-editor [contenteditable="true"]').click();
  await page.keyboard.type('# Matin');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Café et courriels');
  await page.keyboard.press('Enter');
  await page.keyboard.type('## Après-midi');
  await page.getByRole('button', { name: 'Sommaire' }).click();
  const outline = page.getByRole('navigation', { name: 'Sommaire' });
  await expect(outline.getByRole('button')).toHaveText(['Matin', 'Après-midi']);

  // The entry lives in the private "Journal" folder; the previous day has no entry yet.
  await expect(sidebar.getByRole('link', { name: 'Journal', exact: true }).last()).toBeVisible();
  await expect(sidebar.getByRole('link', { name: dayTitle })).toBeVisible();
  const selected = page
    .getByRole('tablist', { name: 'Journal' })
    .getByRole('tab', { selected: true });
  const todayLabel = (await selected.getAttribute('aria-label'))!;
  const index = await days.evaluateAll((els) =>
    els.findIndex((e) => e.getAttribute('aria-selected') === 'true'),
  );
  await days.nth(index === 0 ? 1 : index - 1).click();
  await expect(page.getByRole('button', { name: 'Créer la note du jour' })).toBeVisible();
  await page
    .getByRole('tablist', { name: 'Journal' })
    .getByRole('tab', { name: todayLabel })
    .click();
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue(dayTitle);
  await expect(page.locator('.novio-editor')).toContainText('Café et courriels');
});
