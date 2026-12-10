import { expect, test, type Page } from '@playwright/test';

const mailpit = process.env.E2E_MAILPIT_URL ?? 'http://127.0.0.1:3025';
const password = 'motdepasse-solide-42';

async function signUp(page: Page, email: string) {
  // The admin enables open registration once, through the API, if needed.
  await page.goto('/register');
  const name = email.split('@')[0]!;
  await page.getByLabel('Nom').fill(name);
  await page.getByLabel('Adresse e-mail').fill(email);
  await page.getByLabel('Mot de passe').fill(password);
  await page.getByRole('button', { name: 'Créer un compte' }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible({ timeout: 15_000 });
}

async function ensureOpenRegistration(page: Page) {
  const config = await (await page.request.get('/api/auth/config')).json();
  if (config.needsSetup || config.registrationMode === 'open') return;
  const login = await page.request.post('/api/auth/login', {
    data: { email: 'alice@example.com', password, device: { name: 'e2e', type: 'ios' } },
  });
  const { accessToken } = await login.json();
  await page.request.patch('/api/admin/settings', {
    headers: { authorization: `Bearer ${accessToken}` },
    data: { registrationMode: 'open' },
  });
}

// A new address on each attempt: a retried test (CI) must not find its account already created.
const address = (name: string, retry: number) =>
  retry ? `${name}-${retry}@example.com` : `${name}@example.com`;

test.describe.serial('compte', () => {
  test('clé d’accès : enregistrement puis connexion sans mot de passe', async ({
    page,
    context,
  }, testInfo) => {
    // Chromium virtual authenticator (platform authenticator with user verification).
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
      },
    });

    await ensureOpenRegistration(page);
    await signUp(page, address('passkey', testInfo.retry));
    await page.goto('/settings/security');
    page.once('dialog', (d) => void d.accept('Ordinateur de test'));
    await page.getByRole('button', { name: 'Ajouter une clé d’accès'.replace('’', "'") }).click();
    // The password is asked again before adding a way to sign in.
    await page.locator('#passkey-password').fill(password);
    await page.getByRole('button', { name: 'Continuer', exact: true }).click();
    await expect(page.getByText('Ordinateur de test')).toBeVisible();

    await page.request.post('/api/auth/logout');
    await page.context().clearCookies();
    await page.goto('/login');
    await page.getByRole('button', { name: "Se connecter avec une clé d'accès" }).click();
    await expect(page.getByRole('heading', { name: /^Bonjour, passkey/ })).toBeVisible({
      timeout: 15_000,
    });
  });

  test('mot de passe oublié : e-mail reçu via SMTP puis réinitialisation', async ({
    page,
  }, testInfo) => {
    const email = address('oubli', testInfo.retry);
    await ensureOpenRegistration(page);
    await signUp(page, email);
    await page.context().clearCookies();

    await page.goto('/login');
    await page.getByRole('link', { name: 'Mot de passe oublié ?' }).click();
    await expect(page).toHaveURL(/forgot-password/);
    await page.waitForLoadState('networkidle');
    // Filled again if a late render cleared the field (the browser would then block the empty form).
    const field = page.getByLabel('Adresse e-mail');
    await expect(async () => {
      await field.fill(email);
      await expect(field).toHaveValue(email, { timeout: 1000 });
    }).toPass();
    // What the browser did (reported when the confirmation does not show up).
    const trace: string[] = [];
    page.on('console', (m) => trace.push(`console.${m.type()}: ${m.text()}`));
    page.on('pageerror', (e) => trace.push(`pageerror: ${e.message}`));
    page.on('requestfailed', (r) => trace.push(`failed: ${r.url()} ${r.failure()?.errorText}`));
    page.on('response', (r) => {
      if (r.url().includes('/api/')) trace.push(`${r.status()} ${r.request().method()} ${r.url()}`);
    });
    const sent = page.waitForResponse('**/api/auth/password/forgot', { timeout: 15_000 });
    await page.getByRole('button', { name: 'Envoyer le lien' }).click();
    await sent.catch(async () => {
      trace.push(`champ : « ${await field.inputValue().catch(() => '?')} »`);
    });
    // The confirmation, or the error shown instead (reported as is when the test fails).
    const outcome = page.getByRole('status').or(page.getByRole('alert'));
    await expect(outcome.first(), `${page.url()}\n${trace.join('\n')}`).toBeVisible({
      timeout: 15_000,
    });
    expect(await outcome.first().textContent()).toContain('Si un compte existe');

    // Fetch the e-mail delivered by the worker to Mailpit.
    let link: string | undefined;
    await expect
      .poll(
        async () => {
          const res = await page.request.get(
            `${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${email} subject:Réinitialisation`)}`,
          );
          const { messages } = (await res.json()) as { messages: { ID: string }[] };
          if (!messages.length) return false;
          const msg = await (
            await page.request.get(`${mailpit}/api/v1/message/${messages[0]!.ID}`)
          ).json();
          link = /https?:\/\/\S+reset-password\?token=[\w-]+/.exec(msg.Text as string)?.[0];
          return Boolean(link);
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    await page.goto(new URL(link!).pathname + new URL(link!).search);
    await page.getByLabel('Nouveau mot de passe').fill('un-tout-nouveau-mdp');
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByRole('status')).toContainText('Mot de passe modifié');

    await page.goto('/login');
    await page.getByLabel('Adresse e-mail').fill(email);
    await page.getByLabel('Mot de passe').fill('un-tout-nouveau-mdp');
    await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Bonjour, oubli' })).toBeVisible();
  });
});
