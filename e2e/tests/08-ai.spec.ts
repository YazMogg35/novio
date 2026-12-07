import { expect, test, type Page } from '@playwright/test';

const alice = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(alice.email);
  await page.getByLabel('Mot de passe').fill(alice.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();
}

async function setFeature(page: Page, feature: string, model: string) {
  const box = page.getByTestId(`ai-feature-${feature}`);
  await box.locator('select').selectOption({ label: 'Mock LLM' });
  await box.getByPlaceholder('Modèle').fill(model);
}

test.describe.serial('intelligence artificielle', () => {
  test('configuration par l’administrateur', async ({ page }) => {
    await login(page);
    await page.locator('aside').getByRole('link', { name: 'Paramètres' }).click();
    await page.getByRole('link', { name: 'Intelligence artificielle' }).click();
    await page.getByLabel('Activer les fonctionnalités d’IA').check();
    await page.getByRole('button', { name: 'Ajouter un fournisseur' }).click();
    await page.getByLabel('Nom', { exact: true }).fill('Mock LLM');
    await page.getByLabel('URL de base').fill('http://mockllm:8080/v1');
    await page.getByLabel('Clé API').fill('cle-de-test');
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page.getByRole('listitem').filter({ hasText: 'Mock LLM' })).toBeVisible();
    await expect(page.getByText('cle-de-test')).toHaveCount(0);

    await setFeature(page, 'write', 'mock-writer');
    // Model suggestions are read from the provider.
    await expect(
      page.getByTestId('ai-feature-write').locator('datalist option[value="mock-chat"]'),
    ).toHaveCount(1);
    await setFeature(page, 'chat', 'mock-chat');
    await setFeature(page, 'embed', 'mock-embed');
    await setFeature(page, 'transcribe', 'whisper-1');
    await page.getByTestId('ai-feature-write').getByRole('button', { name: 'Tester' }).click();
    await expect(page.getByText(/Réponse reçue/)).toBeVisible();
    await page.getByRole('button', { name: 'Enregistrer les réglages' }).click();
    await expect(page.getByText('Modifications enregistrées')).toBeVisible();
  });

  test('actions de l’éditeur : sélection et ligne vide', async ({ page }) => {
    await login(page);
    await page.locator('aside').getByRole('link', { name: 'Pâte à pizza' }).click();
    const editor = page.locator('.novio-editor');
    await expect(editor).toContainText('maison');

    // Selection → AI button of the formatting toolbar → "Corriger".
    await editor.getByText('maison').dblclick();
    await page.getByRole('button', { name: 'IA', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Corriger l’orthographe et la grammaire' }).click();
    // On a computer, the answer is shown in the right-hand assistant panel.
    const assistant = page.getByRole('complementary', { name: 'Assistant' });
    const draft = assistant.getByTestId('ai-draft');
    await expect(draft.getByTestId('ai-output')).toHaveText('Texte corrigé par l’IA.');
    await expect(draft).toContainText('Corriger l’orthographe et la grammaire');
    await expect(page.getByTestId('ai-panel')).toHaveCount(0);
    await draft.getByRole('button', { name: 'Remplacer' }).click();
    await expect(editor).toContainText('Texte corrigé par l’IA.');
    await expect(editor).not.toContainText('maison');
    await expect(editor).toContainText('Une pâte');
    // The panel was closed before: it closes again.
    await expect(assistant).toHaveCount(0);

    // Space on an empty line → free prompt → insert.
    await page.locator('.novio-editor [contenteditable="true"]').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    const panel = page.getByTestId('ai-panel');
    await expect(panel).toBeVisible();
    await panel
      .getByPlaceholder('Demandez à l’IA d’écrire ou de modifier…')
      .fill('Écris une introduction');
    await page.keyboard.press('Enter');
    await expect(draft.getByTestId('ai-output')).toHaveText('Paragraphe rédigé par l’IA.');
    await draft.getByRole('button', { name: 'Insérer en dessous' }).click();
    await expect(editor).toContainText('Paragraphe rédigé par l’IA.');
  });

  test('assistant IA : discussion sur toutes les notes avec sources cliquables', async ({
    page,
  }) => {
    await login(page);
    // The side panel open on a page closes when going to the full page (no two conversations).
    await page.locator('aside').getByRole('link', { name: 'Pâte à pizza' }).click();
    await page.getByRole('button', { name: 'Ouvrir l’assistant IA' }).click();
    await expect(page.getByRole('complementary', { name: 'Assistant' })).toBeVisible();
    // Full page, opened from the sidebar (in a tab).
    await page.locator('aside').getByRole('link', { name: 'Demander à mes notes' }).click();
    await expect(page).toHaveURL(/\/ai$/);
    await expect(page.getByRole('complementary', { name: 'Assistant' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Ouvrir l’assistant IA' })).toHaveCount(0);
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Demander à mes notes' })).toBeVisible();
    // The semantic index is built in the background after the settings were saved.
    await expect
      .poll(
        async () => {
          if (/\/ai\/.+/.test(page.url()))
            await main.getByRole('button', { name: 'Nouvelle discussion' }).click();
          await main
            .getByPlaceholder('Posez une question sur vos notes…')
            .fill('Quel est l’ordre du jour de la réunion ?');
          await main.getByRole('button', { name: 'Envoyer' }).click();
          await expect(main.getByTestId('ask-answer').last()).toBeVisible();
          return main.getByRole('list', { name: 'Sources' }).count();
        },
        { timeout: 30_000, intervals: [2000] },
      )
      .toBeGreaterThan(0);
    await expect(main.getByTestId('ask-answer').last()).toContainText("D'après vos notes");
    // Saved: it has its own address and survives a reload.
    await expect(page).toHaveURL(/\/ai\/[0-9a-f-]{36}$/);
    const conversationUrl = page.url();
    await page.reload();
    await expect(main.getByTestId('ask-answer')).toHaveCount(1);
    await expect(main.getByRole('list', { name: 'Sources' })).toBeVisible();
    // A cited page opens next to the conversation, which stays visible.
    await main.getByTestId('ask-answer').last().getByRole('link', { name: '1' }).click();
    await expect(page.getByTestId('split-view')).toBeVisible();
    await expect(main.getByTestId('ask-answer')).toHaveCount(1);
    await page.getByRole('button', { name: 'Fermer la vue scindée' }).click();
    // New conversation, then back to the saved one from the history.
    await main.getByRole('button', { name: 'Nouvelle discussion' }).click();
    await expect(page).toHaveURL(/\/ai$/);
    await expect(main.getByTestId('ask-answer')).toHaveCount(0);
    await main.getByRole('button', { name: 'Historique' }).click();
    const history = page.getByRole('list', { name: 'Historique' });
    const item = history
      .getByRole('listitem')
      .filter({ hasText: 'Quel est l’ordre du jour' })
      .first();
    await item.getByRole('button', { name: 'Renommer la discussion' }).click();
    await page.getByLabel('Renommer la discussion').fill('Ordre du jour');
    await page.keyboard.press('Enter');
    await expect(history.getByText('Ordre du jour', { exact: true })).toBeVisible();
    await history.getByText('Ordre du jour', { exact: true }).click();
    await expect(page).toHaveURL(conversationUrl);
    await expect(main.getByTestId('ask-answer')).toHaveCount(1);
    // Coming back from elsewhere resumes it.
    await page.locator('aside').getByRole('link', { name: 'Accueil' }).click();
    await page.locator('aside').getByRole('link', { name: 'Demander à mes notes' }).click();
    await expect(page).toHaveURL(conversationUrl);
    // Deleted from the history: back to a new conversation.
    await main.getByRole('button', { name: 'Historique' }).click();
    page.once('dialog', (d) => d.accept());
    await history
      .getByRole('listitem')
      .filter({ hasText: 'Ordre du jour' })
      .getByRole('button', { name: 'Supprimer la discussion' })
      .click();
    await expect(page).toHaveURL(/\/ai$/);
    await expect(main.getByTestId('ask-answer')).toHaveCount(0);
    await page.keyboard.press('Escape');

    // The floating button keeps the right-hand panel, with the open page as context.
    await page.locator('aside').getByRole('link', { name: 'Pâte à pizza' }).click();
    await page.getByRole('button', { name: 'Ouvrir l’assistant IA' }).click();
    const panel = page.getByRole('complementary', { name: 'Assistant' });
    await expect(panel.getByLabel(/^Utiliser « /)).toBeChecked();
    await panel.getByPlaceholder('Posez une question sur vos notes…').fill('Résume cette page');
    await page.keyboard.press('Enter');
    await expect(panel.getByTestId('ask-answer')).toHaveCount(1);
    await panel.getByRole('button', { name: 'Nouvelle discussion' }).click();
    await expect(panel.getByTestId('ask-answer')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Fermer' }).click();
    await expect(panel).toBeHidden();
  });
});
