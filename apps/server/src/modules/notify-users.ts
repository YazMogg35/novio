import { eq, inArray } from 'drizzle-orm';
import { notifications, pages, users } from '@novio/db';
import type { AppContext } from '../context';
import { publishUserEvent } from '../lib/events';
import { mailLang, mailTemplates } from '../lib/mail-templates';

/**
 * Creates in-app notifications (and e-mails when SMTP is configured) for a page event.
 * Best-effort: failures are logged, never thrown to the caller.
 */
export async function notifyUsers(
  ctx: AppContext,
  event: {
    type: 'mention' | 'share';
    pageId: string;
    actorId: string | null;
    userIds: string[];
    edit?: boolean;
  },
) {
  const userIds = [...new Set(event.userIds)].filter((id) => id !== event.actorId);
  if (userIds.length === 0) return;
  try {
    const [page] = await ctx.db.select().from(pages).where(eq(pages.id, event.pageId));
    if (!page) return;
    await ctx.db.insert(notifications).values(
      userIds.map((userId) => ({
        userId,
        workspaceId: page.workspaceId,
        type: event.type,
        pageId: page.id,
        actorId: event.actorId,
      })),
    );
    await publishUserEvent(ctx.redis, userIds, { type: 'notifications-changed' });
    if (!ctx.mailer.enabled) return;
    const [actor] = event.actorId
      ? await ctx.db.select().from(users).where(eq(users.id, event.actorId))
      : [];
    const recipients = await ctx.db.select().from(users).where(inArray(users.id, userIds));
    const url = `${ctx.config.PUBLIC_URL}/w/${page.workspaceId}/p/${page.id}`;
    const vars = { actor: actor?.name ?? 'Quelqu’un', page: page.title || 'Sans titre', url };
    for (const r of recipients) {
      if (r.disabledAt) continue;
      const lang = mailLang(r.locale);
      await ctx.mailer.send(
        event.type === 'mention'
          ? mailTemplates.mention(lang, r.email, ctx.config.PUBLIC_URL, vars)
          : mailTemplates.pageShared(lang, r.email, ctx.config.PUBLIC_URL, {
              ...vars,
              edit: Boolean(event.edit),
            }),
      );
    }
  } catch (err) {
    console.error('[novio] notification failed', err);
  }
}
