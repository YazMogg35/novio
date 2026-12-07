import { expect, test, type Page } from '@playwright/test';

const admin = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

// Chromium's fake microphone (a beep), allowed without a prompt.
test.use({
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
  permissions: ['microphone'],
});

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(admin.email);
  await page.getByLabel('Mot de passe').fill(admin.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

test('réunion : enregistrement, transcription et compte rendu', async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page
    .locator('aside')
    .first()
    .getByRole('button', { name: 'Enregistrer une réunion' })
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Prévenez les participants');
  await dialog.getByLabel('Titre de la page').fill('Réunion devis');
  await dialog.getByLabel(/Mon micro seulement/).check();
  await dialog.getByRole('button', { name: 'Démarrer' }).click();

  const bar = page.getByRole('region', { name: 'Réunion' });
  await expect(bar.getByTestId('meeting-elapsed')).toHaveText(/00:0[3-9]/, { timeout: 15_000 });
  await bar.getByRole('button', { name: 'Pause' }).click();
  await bar.getByRole('button', { name: 'Reprendre' }).click();
  await bar.getByRole('button', { name: 'Arrêter et transcrire' }).click();

  // The meeting page opens at once, then fills in when the transcript is ready.
  const title = page.getByRole('textbox', { name: 'Sans titre' });
  await expect(title).toHaveValue(/^Réunion devis/);
  const editor = page.locator('.novio-editor');
  await expect(editor).toContainText('Le devis est prêt', { timeout: 60_000 });
  await expect(editor).toContainText('Marie : envoyer le devis');
  await expect(editor).toContainText('[00:00] Bonjour à tous. Marie envoie le devis demain.');
  await expect(title).toHaveValue('Réunion devis — Point devis', { timeout: 10_000 });
  await expect(page.locator('aside').first().getByRole('link', { name: 'Réunions' })).toBeVisible();
  await expect(bar).toHaveCount(0);
});
