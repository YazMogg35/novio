import { expect, test, type Page } from '@playwright/test';

// The stack starts empty: the first test creates the administrator account.
const admin = {
  name: 'Alice Martin',
  email: 'alice@example.com',
  password: 'motdepasse-solide-42',
};

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(admin.email);
  await page.getByLabel('Mot de passe').fill(admin.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

test.describe.serial('parcours principal', () => {
  test('premier lancement : création du compte administrateur', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/register$/);
    await expect(page.getByRole('heading', { name: 'Bienvenue sur Novio' })).toBeVisible();
    await page.getByLabel('Nom').fill(admin.name);
    await page.getByLabel('Adresse e-mail').fill(admin.email);
    await page.getByLabel('Mot de passe').fill(admin.password);
    await page.getByRole('button', { name: 'Créer un compte' }).click();
    await expect(page.getByRole('heading', { name: 'Bonjour, Alice Martin' })).toBeVisible();
    await expect(page.getByText('Espace de Alice Martin')).toBeVisible();
  });

  test('connexion puis création et renommage d’une page', async ({ page }) => {
    await login(page);
    await page.locator('aside').getByRole('button', { name: 'Nouvelle page' }).click();
    await expect(page).toHaveURL(/\/p\//);
    const title = page.getByRole('textbox', { name: 'Sans titre' });
    await title.fill('Réunion de lancement');
    const sidebar = page.locator('aside');
    await expect(sidebar.getByRole('link', { name: 'Réunion de lancement' })).toBeVisible();

    // The title is persisted server-side.
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue(
      'Réunion de lancement',
    );
  });

  test('sous-page, favoris, corbeille et restauration', async ({ page }) => {
    await login(page);
    const sidebar = page.locator('aside');
    const row = sidebar.getByRole('link', { name: 'Réunion de lancement' }).locator('..');
    await row.hover();
    await row.getByRole('button', { name: 'Ajouter une sous-page ou un dossier' }).click();
    await page.getByRole('menuitem', { name: 'Nouvelle page' }).click();
    await page.getByRole('textbox', { name: 'Sans titre' }).fill('Compte rendu');
    await expect(page.getByRole('navigation').getByText('Réunion de lancement')).toBeVisible();

    await page.getByRole('button', { name: 'Ajouter aux favoris' }).click();
    await expect(sidebar.getByText('Favoris')).toBeVisible();

    const childRow = sidebar.getByRole('link', { name: 'Compte rendu' }).first().locator('..');
    await childRow.hover();
    await childRow.getByRole('button', { name: 'Actions' }).click();
    await page.getByRole('menuitem', { name: 'Mettre à la corbeille' }).click();
    await expect(sidebar.getByRole('link', { name: 'Compte rendu' })).toHaveCount(0);

    await sidebar.getByRole('link', { name: 'Corbeille' }).click();
    await expect(page.getByText('Compte rendu', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Restaurer' }).click();
    await expect(page.getByText('La corbeille est vide.')).toBeVisible();
    await expect(sidebar.getByRole('link', { name: 'Compte rendu' }).first()).toBeAttached();
  });

  test('paramètres : thème sombre et appareils connectés', async ({ page }) => {
    await login(page);
    await page.locator('aside').getByRole('link', { name: 'Paramètres' }).click();
    await page.getByRole('button', { name: 'Sombre' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.getByRole('link', { name: 'Sécurité' }).click();
    await expect(page.getByText('Cet appareil')).toBeVisible();
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
  });

  test('la session survit au rechargement et la déconnexion la ferme', async ({ page }) => {
    await login(page);
    await page.reload();
    await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
    await page.getByRole('button', { name: /Espace de Alice Martin/ }).click();
    await page.getByRole('menuitem', { name: 'Se déconnecter' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
  });
});
