import type { users } from '@novio/db';
import { userPreferences, type User } from '@novio/shared';

export type UserRow = typeof users.$inferSelect;

export function toUserDto(u: UserRow): User {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    instanceRole: u.instanceRole,
    locale: u.locale === 'en' ? 'en' : 'fr',
    theme: u.theme === 'light' || u.theme === 'dark' ? u.theme : 'system',
    totpEnabled: u.totpEnabledAt !== null,
    hasPassword: u.passwordHash !== null,
    preferences: userPreferences.safeParse(u.preferences).data ?? {},
    createdAt: u.createdAt.toISOString(),
  };
}
