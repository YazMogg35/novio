// Bugs found during the full QA pass: each test reproduces the original problem.
import { expect, test, type Page } from '@playwright/test';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(admin.email);
  await page.getByLabel('Mot de passe').fill(admin.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

const title = (page: Page) => page.getByRole('textbox', { name: 'Sans titre' });

async function newDoc(page: Page, name: string, button = 'Nouvelle page') {
  const before = page.url();
  await page.locator('aside').first().getByRole('button', { name: button }).click();
  await expect(page).not.toHaveURL(before);
  await expect(title(page)).toHaveValue('');
  await title(page).fill(name);
}

test.describe.serial('non-régression', () => {
  test('#1 lien direct vers Paramètres › Membres', async ({ page }) => {
    await login(page);
    await page.goto('/settings/members');
    await expect(page).toHaveURL(/\/settings\/members/);
    await expect(page.getByRole('button', { name: 'Inviter' })).toBeVisible();
  });

  test('#3 changer le rôle d’un membre, confirmation avant de le retirer', async ({ page }) => {
    await login(page);
    await page.goto('/settings/members');
    const select = page.getByLabel('Rôle de Claire Client');
    await select.selectOption('member');
    await page.reload();
    await expect(page.getByLabel('Rôle de Claire Client')).toHaveValue('member');
    await page.getByLabel('Rôle de Claire Client').selectOption('guest');
    let asked = '';
    page.once('dialog', (d) => {
      asked = d.message();
      void d.dismiss();
    });
    await page
      .getByRole('listitem')
      .filter({ hasText: 'client@example.com' })
      .getByRole('button', { name: 'Retirer' })
      .click();
    await expect.poll(() => asked).toContain('Retirer Claire Client');
    await expect(
      page.getByRole('listitem').filter({ hasText: 'client@example.com' }),
    ).toBeVisible();
  });

  test('#4 le titre tapé juste avant un rechargement est conservé', async ({ page }) => {
    await login(page);
    const before = page.url();
    await page.locator('aside').first().getByRole('button', { name: 'Nouvelle page' }).click();
    await expect(page).not.toHaveURL(before);
    await expect(title(page)).toHaveValue('');
    await title(page).fill('Titre avant rechargement');
    await page.reload();
    await expect(title(page)).toHaveValue('Titre avant rechargement');
  });

  test('#5 #6 corbeille depuis le menu de la page, annuler, parent supprimé', async ({ page }) => {
    await login(page);
    const sidebar = page.locator('aside').first();
    await newDoc(page, 'Page à jeter');
    await expect(sidebar.getByRole('link', { name: 'Page à jeter' })).toBeVisible();
    await page.waitForTimeout(800);
    await page.locator('header').getByRole('button', { name: 'Options' }).click();
    await page.getByRole('menuitem', { name: 'Mettre à la corbeille' }).click();
    await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
    await page.getByRole('button', { name: 'Annuler' }).click();
    await expect(sidebar.getByRole('link', { name: 'Page à jeter' })).toBeVisible();

    // The open page is a sub-page of the page sent to the trash: the app leaves it.
    await sidebar.getByRole('link', { name: 'Page à jeter' }).click();
    const row = sidebar.getByRole('link', { name: 'Page à jeter' }).locator('..');
    await row.hover();
    await row.getByRole('button', { name: 'Ajouter une sous-page ou un dossier' }).click();
    await page.getByRole('menuitem', { name: 'Nouvelle page' }).click();
    await expect(title(page)).toHaveValue('');
    await title(page).fill('Sous-page ouverte');
    await page.waitForTimeout(800);
    await row.hover();
    await row.getByRole('button', { name: 'Actions' }).click();
    await page.getByRole('menuitem', { name: 'Mettre à la corbeille' }).click();
    await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
  });

  test('#9 nom d’une ligne tapé aussitôt après « Nouveau »', async ({ page }) => {
    await login(page);
    await newDoc(page, 'Base rapide', 'Nouvelle base de données');
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: 'Nouveau', exact: true }).first().click();
    await page.keyboard.type('Ligne complète', { delay: 20 });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('database-row')).toHaveCount(1);
    await page.reload();
    await expect(
      page.getByTestId('database-row').getByRole('textbox', { name: 'Nom', exact: true }),
    ).toHaveValue('Ligne complète');
    await expect(title(page)).toHaveValue('Base rapide');
  });

  test('#11 recherche : Entrée tout de suite ouvre le bon résultat', async ({ page }) => {
    await login(page);
    await newDoc(page, 'Résultat attendu');
    await page.locator('.novio-editor [contenteditable="true"]').click();
    await page.keyboard.type('zygomatique unique');
    await page.waitForTimeout(3500);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
    await page.keyboard.press('Control+k');
    await page.keyboard.type('zygomatique');
    await page.keyboard.press('Enter');
    await expect(title(page)).toHaveValue('Résultat attendu');
  });

  test('#7 #8 téléphone : éditeur et barre des bases dans l’écran', async ({ browser }) => {
    const context = await browser.newContext({
      locale: 'fr-FR',
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    await login(page);
    await page.getByRole('button', { name: 'Déplier la barre latérale' }).first().click();
    await page.locator('aside').first().getByRole('link', { name: 'Résultat attendu' }).click();
    const editor = await page.locator('.novio-editor [contenteditable]').first().boundingBox();
    expect(editor!.x).toBeGreaterThanOrEqual(0);
    await page.getByRole('button', { name: 'Déplier la barre latérale' }).first().click();
    await page.locator('aside').first().getByRole('link', { name: 'Base rapide' }).click();
    const tabs = await page.getByRole('tablist', { name: 'Vues' }).boundingBox();
    const filter = await page.getByRole('button', { name: 'Filtrer' }).boundingBox();
    // The toolbar is below the view tabs, not on top of them.
    expect(filter!.y).toBeGreaterThanOrEqual(tabs!.y + tabs!.height - 1);
    await context.close();
  });
});

test('fichier de code d’une ancienne version : 404 sans cache (pas la page de l’app)', async ({
  request,
}) => {
  const missing = await request.get('/assets/ancienne-version-123.js');
  expect(missing.status()).toBe(404);
  expect(missing.headers()['cache-control']).toBe('no-store');
  const html = await (await request.get('/')).text();
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(html)![1]!;
  const ok = await request.get(script);
  expect(ok.status()).toBe(200);
  expect(ok.headers()['cache-control']).toContain('immutable');
  expect((await request.get('/w/x/p/y')).headers()['cache-control']).toBe('no-cache');
});

test('le propriétaire voit la section « Partagé » même vide et peut y créer une page', async ({
  page,
}) => {
  await login(page);
  const sidebar = page.locator('aside').first();
  await sidebar.getByRole('button', { name: /Espace de Alice Martin/ }).click();
  await page.getByRole('menuitem', { name: 'Nouvel espace de travail' }).click();
  await page.getByLabel('Nom', { exact: true }).fill('Espace vide');
  await page.getByRole('button', { name: 'Créer', exact: true }).click();
  await expect(sidebar.getByRole('button', { name: /Espace vide/ })).toBeVisible();
  const shared = sidebar.locator('div.group\\/section').filter({ hasText: /^Partagé$/ });
  await expect(shared).toBeVisible();
  await shared.hover();
  await shared.getByRole('button', { name: 'Ajouter une page ou un dossier' }).click();
  await page.getByRole('menuitem', { name: 'Nouvelle page' }).click();
  await page.getByRole('textbox', { name: 'Sans titre' }).fill('Note commune');
  await expect(
    sidebar.locator('div:has(> div.group\\/section:has-text("Partagé"))').getByRole('link', {
      name: 'Note commune',
    }),
  ).toBeVisible();
});

test('dupliquer depuis le menu de la page, puis corbeille sans requête en erreur', async ({
  page,
}) => {
  await login(page);
  const sidebar = page.locator('aside').first();
  await newDoc(page, 'Original à copier');
  await page.locator('.novio-editor [contenteditable="true"]').click();
  await page.keyboard.type('Contenu à copier');
  await page.waitForTimeout(2500); // saved by the collaboration server
  const original = page.url();
  await page.locator('header').getByRole('button', { name: 'Options' }).click();
  await page.getByRole('menuitem', { name: 'Dupliquer' }).click();
  await expect(page).not.toHaveURL(original);
  await expect(page.locator('.novio-editor')).toContainText('Contenu à copier');
  const failed: string[] = [];
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/')) failed.push(`${r.status()} ${r.url()}`);
  });
  for (let i = 0; i < 3; i++) {
    // Several rounds: the real-time event and the request's answer race each other.
    await page.locator('header').getByRole('button', { name: 'Options' }).click();
    await page.getByRole('menuitem', { name: 'Mettre à la corbeille' }).click();
    await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: 'Annuler' }).click();
    await page.goBack();
    await expect(page.locator('.novio-editor')).toContainText('Contenu à copier');
  }
  expect(failed).toEqual([]);
  await expect(sidebar.getByRole('link', { name: 'Original à copier', exact: true })).toBeVisible();
});

test('clic droit sur une page de la barre latérale : menu de Novio', async ({ page }) => {
  await login(page);
  const sidebar = page.locator('aside').first();
  await newDoc(page, 'Page au clic droit');
  const row = sidebar.getByRole('link', { name: 'Page au clic droit', exact: true });
  await expect(row).toBeVisible();
  await row.click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Renommer' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Dupliquer' })).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Ajouter aux favoris' }).click();
  await expect(menu).toHaveCount(0);
  await expect(sidebar.getByRole('link', { name: 'Page au clic droit', exact: true })).toHaveCount(
    2,
  ); // in the tree and in "Favoris"
});

test('clic droit sur une carte de l’accueil et une ligne de « Toutes les pages »', async ({
  page,
}) => {
  await login(page);
  const sidebar = page.locator('aside').first();
  await newDoc(page, 'Carte au clic droit');
  await page.waitForTimeout(600);
  await sidebar.getByRole('link', { name: 'Accueil' }).click();
  const card = page.getByRole('main').getByRole('link', { name: /Carte au clic droit/ });
  await card.click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Ouvrir dans un nouvel onglet' })).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Ajouter aux favoris' }).click();
  await expect(menu).toHaveCount(0);
  await expect(sidebar.getByRole('link', { name: 'Carte au clic droit', exact: true })).toHaveCount(
    2,
  );

  // All pages (table view): right click on the row, outside the editable title.
  await sidebar.getByRole('link', { name: 'Toutes les pages' }).click();
  await page.getByRole('tab', { name: 'Vue personnalisée' }).click();
  const row = page
    .getByTestId('database-row')
    .filter({ has: page.locator('input[value="Carte au clic droit"]') });
  await expect(row).toHaveCount(1);
  await row.locator('td').first().click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Dupliquer' }).click();
  await expect(
    page
      .getByTestId('database-row')
      .filter({ has: page.locator('input[value*="Carte au clic droit"]') }),
  ).toHaveCount(2);
  // In the editable title, the browser keeps its own menu (copy, paste).
  await row.locator('input').click({ button: 'right' });
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('coller une image copiée sur un site : le fichier est envoyé et affiché', async ({ page }) => {
  await login(page);
  await newDoc(page, 'Image collée');
  await page.locator('.novio-editor [contenteditable="true"]').click();
  // Clipboard of "Copy image" in a browser: an <img> of the site + the image file itself.
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 40;
    canvas.height = 30;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#6b46ff';
    g.fillRect(0, 0, 40, 30);
    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((b) => resolve(b!), 'image/png'),
    );
    const data = new DataTransfer();
    data.setData(
      'text/html',
      '<meta charset="utf-8"><img src="https://img.example.com/baie.jpg" alt="Baie informatique">',
    );
    data.items.add(new File([blob], 'image.png', { type: 'image/png' }));
    document
      .querySelector('.novio-editor [contenteditable="true"]')!
      .dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
  });
  const image = page.locator('.novio-editor img');
  await expect(image).toHaveCount(1);
  await expect(image).toHaveAttribute('src', /\/api\/files\/.+\/content/);
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBe(40);
  await expect(page.locator('.novio-editor')).not.toContainText('Baie informatique');
});

test('coller un bloc de code au langage abrégé (`ts`) : la page reste affichée', async ({
  page,
}) => {
  await login(page);
  await newDoc(page, 'Code collé');
  await page.locator('.novio-editor [contenteditable="true"]').click();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData(
      'text/html',
      '<pre><code class="language-ts">const answer = 42;</code></pre><pre><code class="language-novio-inconnu">graph TD</code></pre>',
    );
    document
      .querySelector('.novio-editor [contenteditable="true"]')!
      .dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
  });
  await expect(page.locator('.novio-editor pre')).toHaveCount(2);
  await expect(page.locator('.novio-editor')).toContainText('const answer = 42;');
  // Known alias → its language; unknown language → plain text in the selector.
  await expect(page.locator('.novio-editor select').first()).toHaveValue('typescript');
  await expect(page.locator('.novio-editor select').nth(1)).toHaveValue('text');
});

test('coller du Markdown copié sous Windows (CRLF) puis copier le bloc de code', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await login(page);
  await newDoc(page, 'Markdown Windows');
  await page.locator('.novio-editor [contenteditable="true"]').click();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData(
      'text/plain',
      [
        'Ouvrir :',
        '```',
        'https://pbx/webapi/admin/',
        '```',
        '',
        '* **Login** : `TCX`',
        '* Clé',
      ].join('\r\n'),
    );
    document
      .querySelector('.novio-editor [contenteditable="true"]')!
      .dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
  });
  await expect(page.locator('.novio-editor pre')).toHaveText('https://pbx/webapi/admin/');
  await expect(page.locator('.novio-editor [data-content-type="bulletListItem"]')).toHaveCount(2);
  await expect(page.locator('.novio-editor')).not.toContainText('```');

  await page.locator('.novio-editor pre').hover();
  await page.getByRole('button', { name: 'Copier le code' }).click();
  await expect(page.getByText('Code copié')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'https://pbx/webapi/admin/',
  );
});

test('ligne coupée en bas de l’écran : la fenêtre ne défile pas (pas de décalage du texte)', async ({
  page,
}) => {
  await login(page);
  await newDoc(page, 'Longue liste');
  await page.locator('.novio-editor [contenteditable="true"]').click();
  for (let i = 1; i <= 60; i++) {
    await page.keyboard.type(`Ligne ${i}`);
    await page.keyboard.press('Enter');
  }
  const viewport = page.viewportSize()!;
  // The block handles of the line cut by the bottom edge go past the window.
  await page.mouse.move(viewport.width / 2, viewport.height - 3);
  await page.waitForTimeout(300);
  const scrolled = await page.evaluate(() => {
    window.scrollBy(0, 100);
    return document.scrollingElement!.scrollTop;
  });
  expect(scrolled).toBe(0);
});
