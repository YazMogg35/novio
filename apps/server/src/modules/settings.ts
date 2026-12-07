import { instanceSettings } from '@novio/db';
import type { InstanceSettings } from '@novio/shared';
import type { AppContext } from '../context';

export async function getInstanceSettings(ctx: AppContext): Promise<InstanceSettings> {
  const rows = await ctx.db.select().from(instanceSettings);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const mode = map.get('registrationMode');
  return {
    registrationMode:
      mode === 'open' || mode === 'invite' ? mode : ctx.config.DEFAULT_REGISTRATION_MODE,
  };
}

export async function updateInstanceSettings(ctx: AppContext, patch: Partial<InstanceSettings>) {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    await ctx.db
      .insert(instanceSettings)
      .values({ key, value })
      .onConflictDoUpdate({ target: instanceSettings.key, set: { value, updatedAt: new Date() } });
  }
  return getInstanceSettings(ctx);
}
