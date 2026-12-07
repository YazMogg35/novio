import type { Queue } from 'bullmq';
import nodemailer, { type Transporter } from 'nodemailer';
import type { Config } from '../config';
import { MAIL_LOGO_PNG_BASE64 } from './mail-logo';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  readonly enabled: boolean;
  send(message: MailMessage): Promise<void>;
}

export const MAIL_LOGO_CID = 'logo@novio';

/** Sends synchronously through SMTP. Used by the worker and by the admin "test e-mail" action. */
export class SmtpMailer implements Mailer {
  readonly enabled = true;
  private readonly transport: Transporter;

  constructor(private readonly config: Config) {
    this.transport = nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: config.SMTP_SECURE,
      auth: config.SMTP_USER
        ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD ?? '' }
        : undefined,
      tls: { rejectUnauthorized: config.SMTP_TLS_REJECT_UNAUTHORIZED },
      connectionTimeout: 15_000,
    });
  }

  async send(message: MailMessage): Promise<void> {
    await this.transport.sendMail({
      from: this.config.SMTP_FROM,
      ...message,
      // Logo embedded in the message: mail apps block remote images by default.
      attachments: message.html.includes(`cid:${MAIL_LOGO_CID}`)
        ? [
            {
              filename: 'novio.png',
              content: Buffer.from(MAIL_LOGO_PNG_BASE64, 'base64'),
              contentType: 'image/png',
              cid: MAIL_LOGO_CID,
            },
          ]
        : undefined,
    });
  }
}

export const MAIL_JOB = 'email.send';

/** Queues e-mails on BullMQ so that request handlers never wait for (or fail on) SMTP. */
export class QueueMailer implements Mailer {
  readonly enabled = true;
  constructor(private readonly queue: Queue) {}

  async send(message: MailMessage): Promise<void> {
    await this.queue.add(MAIL_JOB, message, {
      attempts: 6,
      backoff: { type: 'exponential', delay: 10_000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });
  }
}

export class NullMailer implements Mailer {
  readonly enabled = false;
  async send(): Promise<void> {}
}

/** Keeps messages in memory (tests). */
export class MemoryMailer implements Mailer {
  readonly enabled = true;
  readonly sent: MailMessage[] = [];
  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
  }
}
