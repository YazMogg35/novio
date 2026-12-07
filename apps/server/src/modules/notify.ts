import { mailLang, mailTemplates, type SecurityEvent } from '../lib/mail-templates';
import type { AppContext } from '../context';
import type { UserRow } from './users';

/** Best-effort security e-mail; never fails the calling request. */
export async function sendSecurityAlert(
  ctx: AppContext,
  user: Pick<UserRow, 'email' | 'name' | 'locale'>,
  event: SecurityEvent,
  detail?: string,
) {
  if (!ctx.mailer.enabled) return;
  await ctx.mailer
    .send(
      mailTemplates.securityAlert(mailLang(user.locale), user.email, ctx.config.PUBLIC_URL, {
        name: user.name,
        event,
        detail,
      }),
    )
    .catch((err: unknown) => console.error('[novio] security alert not queued', err));
}
