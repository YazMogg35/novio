import { createHmac } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

// Turns two-factor authentication on for the shared test account, and always off again (the other
// files log in with the password only).
const alice = { email: 'alice@example.com', password: 'motdepasse-solide-42' };

/** RFC 6238 code (SHA-1, 6 digits, 30 s) from a base32 secret. */
function totp(secret: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secret.replace(/=+$/, '').toUpperCase())
    bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0xf;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function openSecurity(page: Page) {
  await page.goto('/settings/security');
  await expect(page.getByText('Double authentification (TOTP)')).toBeVisible();
}

const codesIn = async (page: Page) => {
  const spans = page.getByTestId('recovery-codes').locator('pre span');
  await expect(spans).toHaveCount(10);
  return (await spans.allTextContents()).map((c) => c.trim());
};

/** Recovery codes not used yet: whatever happens, two of them turn 2FA off at the end. */
let spare: string[] = [];

async function disableTotp(request: APIRequestContext) {
  const step1 = await request.post('/api/auth/login', {
    data: { email: alice.email, password: alice.password },
  });
  const body = (await step1.json()) as { mfaRequired?: boolean; mfaToken?: string };
  if (!body.mfaRequired) return;
  const step2 = await request.post('/api/auth/login/totp', {
    data: { mfaToken: body.mfaToken, code: spare.pop() },
  });
  const { accessToken } = (await step2.json()) as { accessToken: string };
  await request.post('/api/me/totp/disable', {
    headers: { authorization: `Bearer ${accessToken}` },
    data: { code: spare.pop(), password: alice.password },
  });
}

test.afterEach(async ({ request }) => {
  if (spare.length >= 2) await disableTotp(request);
});

test('double authentification : codes de secours, nouveaux codes, connexion', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(alice.email);
  await page.getByLabel('Mot de passe').fill(alice.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();

  await openSecurity(page);
  // The password is asked again before adding a way to sign in.
  await page.locator('#totp-setup-password').fill(alice.password);
  await page.getByRole('button', { name: 'Activer', exact: true }).click();
  const secret = (await page.locator('code').first().textContent())!.trim();
  await page.getByLabel('Code à 6 chiffres').fill(totp(secret));
  await page.getByRole('button', { name: 'Vérifier' }).click();
  const first = await codesIn(page);
  spare = first.slice(2);

  // Later: how many are left, and a new set (asked with a recovery code: a TOTP code is single use
  // per 30 s step).
  await openSecurity(page);
  await expect(page.getByTestId('recovery-remaining')).toHaveText(
    '10 codes de secours encore utilisables.',
  );
  await page.getByLabel(/Code de votre application/).fill(first[0]!);
  await page.getByRole('button', { name: 'Générer de nouveaux codes' }).click();
  const second = await codesIn(page);
  spare = second.slice(2);
  expect(second).not.toContain(first[1]);

  // Log in again: an old code is refused, a new one works.
  await page.request.post('/api/auth/logout');
  await page.goto('/login');
  await page.getByLabel('Adresse e-mail').fill(alice.email);
  await page.getByLabel('Mot de passe').fill(alice.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  const code = page.getByLabel('Code de l’application ou code de secours');
  await code.fill(first[1]!);
  await page.getByRole('button', { name: 'Vérifier' }).click();
  await expect(page.getByText('Code invalide')).toBeVisible();
  await code.fill(second[0]!.toUpperCase());
  await page.getByRole('button', { name: 'Vérifier' }).click();
  await expect(page.getByRole('heading', { name: /Bonjour/ })).toBeVisible();

  // Back to normal for the other tests.
  await openSecurity(page);
  await expect(page.getByTestId('recovery-remaining')).toHaveText(
    '9 codes de secours encore utilisables.',
  );
  await page.getByLabel('Mot de passe', { exact: true }).fill(alice.password);
  await page.getByLabel('Code à 6 chiffres').fill(second[1]!);
  await page.getByRole('button', { name: 'Désactiver' }).click();
  await expect(page.getByText('Désactivée')).toBeVisible();
  spare = [];
});
