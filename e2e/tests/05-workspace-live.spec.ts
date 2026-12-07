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
  await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('');
  await page.getByRole('textbox', { name: 'Sans titre' }).fill(title);
  await expect(page.locator('aside').getByRole('link', { name: title })).toBeVisible();
}

test.describe.serial('espaces de travail et temps réel', () => {
  test('la barre latérale se met à jour en direct sur un autre appareil', async ({
    page,
    browser,
  }) => {
    await login(page);
    const other = await (await browser.newContext({ locale: 'fr-FR' })).newPage();
    await login(other);
    // Give the second device time to open its live stream.
    await other.waitForTimeout(1000);

    await newPage(page, 'Créée sur le premier appareil');
    await expect(
      other.locator('aside').getByRole('link', { name: 'Créée sur le premier appareil' }),
    ).toBeVisible({
      timeout: 10_000,
    });
    await other.context().close();
  });

  test('« Déplacer vers… » depuis le menu de la page', async ({ page }) => {
    await login(page);
    await newPage(page, 'Classeur');
    await newPage(page, 'Feuille volante');
    await page.locator('header').getByRole('button', { name: 'Options' }).click();
    await page.getByRole('menuitem', { name: 'Déplacer vers…' }).click();
    await page.getByPlaceholder('Rechercher une page de destination…').fill('class');
    await page.getByRole('option', { name: 'Classeur' }).click();
    await expect(page.getByRole('navigation', { name: "Fil d'Ariane" })).toContainText('Classeur');
  });

  test('rétroliens affichés sous le titre', async ({ page }) => {
    await login(page);
    // "Page source" links to "Page cible" (03-editor.spec.ts).
    await page.locator('aside').getByRole('link', { name: 'Page cible' }).click();
    await page.getByRole('button', { name: '1 rétrolien' }).click();
    await page.getByRole('main').getByRole('link', { name: 'Page source' }).click();
    await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Page source');
  });

  test('créer, renommer puis supprimer un espace de travail', async ({ page }) => {
    await login(page);
    await page
      .locator('aside')
      .getByRole('button', { name: /Espace de Alice Martin/ })
      .click();
    await page.getByRole('menuitem', { name: 'Nouvel espace de travail' }).click();
    await page.getByLabel('Icône (emoji)').fill('🚀');
    await page.getByLabel('Nom').fill('Projet Fusée');
    await page.getByRole('button', { name: 'Créer' }).click();
    await expect(page.locator('aside').getByRole('button', { name: /Projet Fusée/ })).toBeVisible();

    await page.locator('aside').getByRole('link', { name: 'Paramètres' }).click();
    await page.getByRole('link', { name: 'Espace de travail' }).click();
    await expect(page.getByLabel('Nom')).toHaveValue('Projet Fusée');
    await page.getByLabel('Nom').fill('Projet Lune');
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Modifications enregistrées')).toBeVisible();

    page.once('dialog', (d) => void d.accept('Projet Lune'));
    await page.getByRole('button', { name: 'Supprimer cet espace' }).click();
    await expect(
      page.locator('aside').getByRole('button', { name: /Espace de Alice Martin/ }),
    ).toBeVisible();
    await page
      .locator('aside')
      .getByRole('button', { name: /Espace de Alice Martin/ })
      .click();
    await expect(page.getByRole('menuitem', { name: /Projet Lune/ })).toHaveCount(0);
  });
});
