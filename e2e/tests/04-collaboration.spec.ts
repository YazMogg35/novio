import { expect, test, type Browser, type Page } from '@playwright/test';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page, email = admin.email, password = admin.password) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(email);
  await page.getByLabel('Mot de passe').fill(password);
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

async function openMenu(page: Page) {
  await page.locator('header').getByRole('button', { name: 'Options' }).click();
}

const editor = (page: Page) => page.locator('.novio-editor [contenteditable]').first();

async function guestPage(browser: Browser) {
  const context = await browser.newContext({ locale: 'fr-FR' });
  return context.newPage();
}

test.describe.serial('partage et collaboration', () => {
  test('partager une page avec une personne sans compte, puis la mentionner', async ({
    page,
    browser,
  }) => {
    await login(page);
    await newPage(page, 'Dossier client');
    await page.getByRole('textbox', { name: 'Sans titre' }).press('Enter');
    await page.keyboard.type('Contenu confidentiel du client');

    // Share with an e-mail that has no account: an invitation link is produced.
    await page.getByRole('button', { name: 'Partager' }).click();
    await page.getByLabel('Adresse e-mail').fill('client@example.com');
    await page.getByLabel('Accès', { exact: true }).selectOption('edit');
    await page.getByRole('button', { name: 'Inviter' }).click();
    const link = await page.getByTestId('share-invite-link').textContent();
    expect(link).toContain('/invite/');
    await page.keyboard.press('Escape');

    // The invitee signs up from the link and only sees the shared page.
    const guest = await guestPage(browser);
    await guest.goto(new URL(link!).pathname);
    await guest.getByRole('link', { name: 'Créer mon compte pour rejoindre' }).click();
    await guest.getByLabel('Nom').fill('Claire Client');
    await guest.getByLabel('Mot de passe').fill('motdepasse-client-1');
    await guest.getByRole('button', { name: 'Créer un compte' }).click();
    // Signing up from a share invitation opens the shared page directly.
    await expect(guest.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Dossier client');
    const guestSidebar = guest.locator('aside');
    await expect(guestSidebar.getByText('Partagées avec moi')).toBeVisible();
    await expect(guestSidebar.getByRole('link', { name: 'Dossier client' })).toBeVisible();
    await expect(guestSidebar.getByRole('link', { name: 'Notes de réunion' })).toHaveCount(0);

    // Alice mentions the guest: a notification appears for them.
    await page.locator('.novio-editor [contenteditable="true"]').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' @');
    // Typing @ refreshes the member list in the background (Claire joined a moment ago).
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.waitForTimeout(500);
    await page.keyboard.type('Claire');
    await expect(page.getByRole('listbox').getByText('client@example.com')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('.novio-user-mention', { hasText: '@Claire Client' })).toBeVisible();

    await expect
      .poll(
        async () => {
          await guest.reload();
          // Bounded wait: the badge only exists once there is something unread.
          return guest
            .getByTestId('unread-count')
            .textContent({ timeout: 2000 })
            .catch(() => null);
        },
        { timeout: 20_000, intervals: [1500] },
      )
      .toBe('1');
    await guestSidebar.getByRole('button', { name: /Notifications/ }).click();
    await guest
      .getByRole('button', { name: /Alice Martin vous a mentionné dans Dossier client/ })
      .click();
    await expect(guest.getByRole('textbox', { name: 'Sans titre' })).toHaveValue('Dossier client');
    await expect(guest.locator('.novio-editor')).toContainText('Contenu confidentiel');
    await guest.context().close();
  });

  test('verrouiller une page la rend non modifiable', async ({ page }) => {
    await login(page);
    await page.locator('aside').getByRole('link', { name: 'Dossier client' }).click();
    await expect(editor(page)).toHaveAttribute('contenteditable', 'true');
    await openMenu(page);
    await page.getByRole('menuitem', { name: 'Verrouiller la page' }).click();
    await expect(page.locator('header').getByText('Verrouillée')).toBeVisible();
    await expect(editor(page)).toHaveAttribute('contenteditable', 'false');
    await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveAttribute('readonly', '');
    await openMenu(page);
    await page.getByRole('menuitem', { name: 'Déverrouiller la page' }).click();
    await expect(editor(page)).toHaveAttribute('contenteditable', 'true');
  });

  test('modèles : créer une page à partir d’un modèle', async ({ page }) => {
    await login(page);
    await newPage(page, 'Modèle de compte rendu');
    await page.getByRole('textbox', { name: 'Sans titre' }).press('Enter');
    await page.keyboard.type('## Participants');
    await page.waitForTimeout(500);
    await openMenu(page);
    await page.getByRole('menuitem', { name: 'Transformer en modèle' }).click();
    const sidebar = page.locator('aside');
    await expect(sidebar.getByText('Modèles')).toBeVisible();
    await page.getByRole('button', { name: 'Utiliser ce modèle' }).first().click();
    await expect(page.getByRole('textbox', { name: 'Sans titre' })).toHaveValue(
      'Modèle de compte rendu',
    );
    await expect(
      page.locator('header').getByRole('button', { name: 'Utiliser ce modèle' }),
    ).toHaveCount(0);
    await expect(page.locator('.novio-editor h2', { hasText: 'Participants' })).toBeVisible();
  });

  test('impression : seule la page est imprimée', async ({ page }) => {
    await login(page);
    await page.locator('aside').getByRole('link', { name: 'Dossier client' }).click();
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('aside')).toBeHidden();
    await expect(page.locator('header')).toBeHidden();
    await expect(page.locator('.novio-editor')).toContainText('Contenu confidentiel');
  });
});
