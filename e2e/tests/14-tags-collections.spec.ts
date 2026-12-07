import { expect, test, type Page } from '@playwright/test';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(admin.email);
  await page.getByLabel('Mot de passe').fill(admin.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

test('tags, toutes les pages et collections', async ({ page }) => {
  test.setTimeout(90_000);
  await login(page);
  const sidebar = page.locator('aside').first();
  const before = page.url();
  await sidebar.getByRole('button', { name: 'Nouvelle page' }).click();
  await expect(page).not.toHaveURL(before);
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('');
  await page.getByRole('textbox', { name: 'Sans titre' }).fill('Liste de courses');

  // Tag created from the page's properties.
  const info = page.getByTestId('page-info');
  await info.getByRole('button', { name: 'Propriétés' }).click();
  await info.getByRole('button', { name: 'Tags' }).click();
  await page.getByLabel('Rechercher ou créer…').fill('Maison');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(info).toContainText('Maison');

  // The tag appears in the sidebar and lists its pages.
  await sidebar.getByRole('link', { name: 'Maison' }).click();
  const view = page.getByTestId('pages-view');
  await expect(view.getByRole('textbox', { name: 'Nom', exact: true }).first())
    .toHaveValue('Liste de courses')
    .catch(async (err: Error) => {
      // What the tag page shows instead (CI diagnosis).
      const shown = await page
        .getByRole('main')
        .innerText()
        .catch(() => '?');
      throw new Error(`${err.message}\n--- page affichée : ${shown.slice(0, 600)}`);
    });

  // All pages: the page is there, most recently edited first; calendar on the edit date.
  await sidebar.getByRole('link', { name: 'Toutes les pages' }).click();
  await page.getByRole('tab', { name: 'Vue personnalisée' }).click();
  await expect(view.getByRole('textbox', { name: 'Nom', exact: true }).first()).toHaveValue(
    'Liste de courses',
  );
  await view.getByRole('radio', { name: 'Calendrier' }).click();
  await expect(
    view.getByTestId('calendar-item').filter({ hasText: 'Liste de courses' }),
  ).toBeVisible();
  await view.getByRole('radio', { name: 'Tableau' }).click();

  // Filter on the tag, saved as a collection.
  await view.getByRole('button', { name: 'Filtrer' }).click();
  await page.getByRole('button', { name: '+ Ajouter un filtre' }).click();
  const filter = page.getByTestId('filter-row');
  await filter.getByLabel('Propriétés').selectOption({ label: 'Tags' });
  await filter.getByLabel('Valeur').selectOption({ label: 'Maison' });
  await page.keyboard.press('Escape');
  await expect(view.getByTestId('database-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Enregistrer comme collection' }).click();
  await page.getByLabel('Nom de la collection').fill('Courses');
  await page.getByRole('button', { name: 'Enregistrer comme collection' }).last().click();
  await expect(sidebar.getByRole('link', { name: 'Courses', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/collections\//);
  await expect(view.getByTestId('database-row')).toHaveCount(1);

  // The collection keeps its filters after a reload.
  await page.reload();
  await expect(page.getByTestId('pages-view').getByTestId('database-row')).toHaveCount(1);
  await page.getByRole('textbox', { name: 'Nom de la collection' }).fill('Courses de la maison');
  await page.keyboard.press('Enter');
  await expect(sidebar.getByRole('link', { name: 'Courses de la maison' })).toBeVisible();
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Supprimer la collection' }).click();
  await expect(sidebar.getByRole('link', { name: 'Courses de la maison' })).toHaveCount(0);
});
