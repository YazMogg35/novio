import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SmtpMailer } from '../src/lib/mail';
import { mailTemplates } from '../src/lib/mail-templates';
import { testConfig } from './helpers';

let mailpit: StartedTestContainer;

beforeAll(async () => {
  mailpit = await new GenericContainer('axllent/mailpit:latest')
    .withExposedPorts(1025, 8025)
    .withWaitStrategy(Wait.forHttp('/livez', 8025))
    .start();
});
afterAll(async () => {
  await mailpit?.stop();
});

describe('SMTP delivery (Mailpit)', () => {
  it('delivers HTML + text e-mails through a real SMTP server', async () => {
    const config = testConfig({
      SMTP_HOST: mailpit.getHost(),
      SMTP_PORT: String(mailpit.getMappedPort(1025)),
      SMTP_FROM: 'Novio <novio@example.com>',
    });
    expect(config.mailEnabled).toBe(true);
    await new SmtpMailer(config).send(mailTemplates.test('admin@example.com'));

    const api = `http://${mailpit.getHost()}:${mailpit.getMappedPort(8025)}/api/v1`;
    const list = (await (await fetch(`${api}/messages`)).json()) as {
      messages: {
        ID: string;
        Subject: string;
        From: { Address: string };
        To: { Address: string }[];
      }[];
    };
    const msg = list.messages[0]!;
    expect(msg.Subject).toBe('Novio : e-mail de test');
    expect(msg.From.Address).toBe('novio@example.com');
    expect(msg.To[0]!.Address).toBe('admin@example.com');
    const full = (await (await fetch(`${api}/message/${msg.ID}`)).json()) as {
      HTML: string;
      Text: string;
      Inline: { ContentID: string; ContentType: string }[];
    };
    // The logo is embedded (inline attachment), not loaded from the server.
    expect(full.HTML).toContain('cid:logo@novio');
    expect(full.Inline).toEqual([
      expect.objectContaining({ ContentID: 'logo@novio', ContentType: 'image/png' }),
    ]);
    expect(full.Text).toContain('fonctionne');
  });
});
