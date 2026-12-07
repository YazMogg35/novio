import { expect, test, type Page } from '@playwright/test';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(admin.email);
  await page.getByLabel('Mot de passe').fill(admin.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

const rows = (page: Page) => page.getByTestId('database-row');

test.describe.serial('bases de données', () => {
  test('tableau : lignes, propriétés, filtres, kanban et calendrier', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page);
    const before = page.url();
    await page.locator('aside').getByRole('button', { name: 'Nouvelle base de données' }).click();
    await expect(page).not.toHaveURL(before);
    await page.getByRole('textbox', { name: 'Sans titre' }).fill('Projets');
    await expect(page.getByTestId('database-table')).toBeVisible();

    // Rows: "Nouveau" focuses the title of the new row.
    for (const title of ['Site web', 'Application']) {
      await page.getByRole('button', { name: 'Nouveau', exact: true }).first().click();
      await expect(
        rows(page).last().getByRole('textbox', { name: 'Nom', exact: true }),
      ).toBeFocused();
      await page.keyboard.type(title);
      await page.keyboard.press('Enter');
    }
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).nth(1).getByRole('textbox', { name: 'Nom', exact: true })).toHaveValue(
      'Application',
    );

    // Select value from the default "Statut" property.
    await rows(page).first().getByRole('button', { name: 'Statut' }).click();
    await page.getByRole('option', { name: 'En cours' }).click();
    await expect(rows(page).first()).toContainText('En cours');
    // New option created from the cell.
    await rows(page).nth(1).getByRole('button', { name: 'Statut' }).click();
    await page.getByLabel('Rechercher ou créer…').fill('Bloqué');
    await page.keyboard.press('Enter');
    await expect(rows(page).nth(1)).toContainText('Bloqué');

    // New number property, value typed in the cell.
    await page.getByRole('button', { name: 'Ajouter une propriété' }).click();
    await page.getByRole('menuitem', { name: 'Nombre' }).click();
    await rows(page).first().getByRole('button', { name: 'Nombre' }).click();
    await page.keyboard.type('5');
    await page.keyboard.press('Enter');
    await expect(rows(page).first()).toContainText('5');

    // Filter: Statut is "En cours".
    await page.getByRole('button', { name: 'Filtrer' }).click();
    await page.getByRole('button', { name: '+ Ajouter un filtre' }).click();
    const filter = page.getByTestId('filter-row');
    await filter.getByLabel('Propriétés').selectOption({ label: 'Statut' });
    await filter.getByLabel('Valeur').selectOption({ label: 'En cours' });
    await page.keyboard.press('Escape');
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first().getByRole('textbox', { name: 'Nom', exact: true })).toHaveValue(
      'Site web',
    );

    // Board view grouped by Statut: drag a card to another column.
    await page.getByRole('button', { name: 'Ajouter une vue' }).click();
    await page.getByRole('menuitem', { name: 'Kanban' }).click();
    const board = page.getByTestId('database-board');
    await expect(board.getByRole('region', { name: 'En cours' })).toContainText('Site web');
    await expect(board.getByRole('region', { name: 'Bloqué' })).toContainText('Application');
    await board
      .getByTestId('board-card')
      .filter({ hasText: 'Application' })
      .dragTo(board.getByRole('region', { name: 'Terminé' }));
    await expect(board.getByRole('region', { name: 'Terminé' })).toContainText('Application');

    // Calendar on the "Date" property: add an item on a day.
    await page.getByRole('button', { name: 'Ajouter une vue' }).click();
    await page.getByRole('menuitem', { name: 'Calendrier' }).click();
    const calendar = page.getByTestId('database-calendar');
    const day = await calendar.locator('[data-day]').nth(10).getAttribute('data-day');
    await calendar.locator(`[data-day="${day}"]`).hover();
    await calendar.getByRole('button', { name: `Nouveau ${day}` }).click();
    await expect(calendar.locator(`[data-day="${day}"]`).getByTestId('calendar-item')).toHaveCount(
      1,
    );

    // Everything is saved: after a reload, views, filter and values are back.
    await page.reload();
    await expect(page.getByRole('tablist', { name: 'Vues' }).getByRole('tab')).toHaveCount(3);
    await page.getByRole('tablist', { name: 'Vues' }).getByRole('tab', { name: 'Tableau' }).click();
    await expect(rows(page)).toHaveCount(1);
    await page.getByRole('tablist', { name: 'Vues' }).getByRole('tab', { name: 'Kanban' }).click();
    await expect(
      page.getByTestId('database-board').getByRole('region', { name: 'Terminé' }),
    ).toContainText('Application');

    // Rows are not listed in the sidebar, the database is.
    const sidebar = page.locator('aside');
    await expect(sidebar.getByRole('link', { name: 'Projets' })).toBeVisible();
    await expect(sidebar.getByRole('link', { name: 'Site web' })).toHaveCount(0);
  });

  test('page d’une ligne : propriétés au-dessus du document', async ({ page }) => {
    await login(page);
    await page.locator('aside').getByRole('link', { name: 'Projets' }).click();
    await page.getByRole('tablist', { name: 'Vues' }).getByRole('tab', { name: 'Kanban' }).click();
    await page.getByTestId('board-card').filter({ hasText: 'Site web' }).click();
    await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Site web');
    const props = page.getByTestId('row-properties');
    await expect(props).toContainText('En cours');
    await expect(props).toContainText('5');
    await props.getByRole('button', { name: 'Statut' }).click();
    await page.getByRole('option', { name: 'Terminé' }).click();
    await expect(props).toContainText('Terminé');
    // Back to the database through the link above the properties.
    await props.getByRole('link', { name: 'Projets' }).click();
    await page.getByRole('tablist', { name: 'Vues' }).getByRole('tab', { name: 'Kanban' }).click();
    await expect(
      page.getByTestId('database-board').getByRole('region', { name: 'Terminé' }),
    ).toContainText('Site web');
  });
});
