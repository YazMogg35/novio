import { expect, test, type Page } from '@playwright/test';

const alice = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(alice.email);
  await page.getByLabel('Mot de passe').fill(alice.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

test('bibliothèque : onglets, sous-pages, récentes, favoris et recherche', async ({ page }) => {
  await login(page);
  const sidebar = page.locator('aside').first();
  const title = page.getByRole('textbox', { name: 'Sans titre' });
  /** Waits for the new page to be open (empty title) before typing its title. */
  const named = async (before: string, name: string) => {
    await expect(page).not.toHaveURL(before);
    await expect(title).toHaveValue('');
    await title.fill(name);
  };

  // A page shared with the workspace, with a sub-page; a private page.
  const shared = sidebar.locator('div.group\\/section').filter({ hasText: /^Partagé$/ });
  await shared.hover();
  let before = page.url();
  await shared.getByRole('button', { name: 'Ajouter une page ou un dossier' }).click();
  await page.getByRole('menuitem', { name: 'Nouvelle page' }).click();
  await named(before, 'Wiki de l’équipe');
  const wikiRow = sidebar.getByRole('link', { name: 'Wiki de l’équipe', exact: true });
  await expect(wikiRow).toBeVisible();
  await wikiRow.hover();
  before = page.url();
  await sidebar
    .locator('[data-page-id]')
    .filter({ hasText: 'Wiki de l’équipe' })
    .getByRole('button', { name: 'Ajouter une sous-page ou un dossier' })
    .click();
  await page.getByRole('menuitem', { name: 'Nouvelle page' }).click();
  await named(before, 'Procédures internes');
  await expect(sidebar.getByRole('link', { name: 'Procédures internes' })).toBeVisible();
  await page.waitForTimeout(500);
  before = page.url();
  await sidebar.getByRole('button', { name: 'Nouvelle page' }).click();
  await named(before, 'Carnet privé');
  await page.waitForTimeout(800);

  await sidebar.getByRole('link', { name: 'Toutes les pages' }).click();
  const tabs = page.getByRole('tablist', { name: 'Toutes les pages' });
  await expect(tabs.getByRole('tab', { name: 'Espace partagé' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const rows = page.getByTestId('library-row');
  const wiki = rows.filter({ hasText: 'Wiki de l’équipe' });
  await expect(wiki).toContainText('Alice Martin');
  await expect(wiki).toContainText('Espace partagé');
  await expect(rows.filter({ hasText: 'Carnet privé' })).toHaveCount(0);
  await wiki.getByRole('button', { name: 'Déplier' }).click();
  const child = rows.filter({ hasText: 'Procédures internes' });
  await expect(child).toContainText('Wiki de l’équipe'); // its location: the parent page

  await tabs.getByRole('tab', { name: 'Pages privées' }).click();
  await expect(page).toHaveURL(/tab=private/);
  await expect(rows.filter({ hasText: 'Carnet privé' })).toBeVisible();
  await expect(rows.filter({ hasText: 'Wiki de l’équipe' })).toHaveCount(0);

  // Recent: the pages just opened, most recent first, with the time of the visit.
  await tabs.getByRole('tab', { name: 'Récentes' }).click();
  await expect(page.getByRole('columnheader', { name: 'Dernière visite' })).toBeVisible();
  await expect(rows.first()).toContainText('Carnet privé');
  await expect(rows.first()).toContainText('À l’instant');

  // Right click on a row: the page menu; the favorite appears in its tab.
  await rows.filter({ hasText: 'Procédures internes' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Ajouter aux favoris' }).click();
  await tabs.getByRole('tab', { name: 'Favoris' }).click();
  await expect(rows.filter({ hasText: 'Procédures internes' })).toBeVisible();
  await expect(rows.filter({ hasText: 'Carnet privé' })).toHaveCount(0);

  // Search among the titles of the tab.
  await tabs.getByRole('tab', { name: 'Récentes' }).click();
  await page.getByRole('button', { name: 'Rechercher un titre' }).click();
  await page.getByLabel('Rechercher un titre').fill('procedures');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Procédures internes');

  // A click opens the page.
  await rows.first().getByRole('link', { name: 'Procédures internes' }).click();
  await expect(title).toHaveValue('Procédures internes');
});
