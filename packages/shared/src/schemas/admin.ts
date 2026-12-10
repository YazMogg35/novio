import { z } from 'zod';
import { registrationMode } from './auth';
import { idSchema, isoDate } from './common';
import { instanceRole } from './users';

export const instanceSettingsSchema = z.object({
  registrationMode,
});
export type InstanceSettings = z.infer<typeof instanceSettingsSchema>;

export const updateInstanceSettingsBody = instanceSettingsSchema.partial();

/** Settings as shown to administrators, with what the server was started with. */
export const adminSettingsSchema = instanceSettingsSchema.extend({
  /** The interactive API documentation is served on /api/docs (SWAGGER_ENABLED). */
  apiDocs: z.boolean(),
});
export type AdminSettings = z.infer<typeof adminSettingsSchema>;

export const adminUserSchema = z.object({
  id: idSchema,
  email: z.string(),
  name: z.string(),
  instanceRole,
  totpEnabled: z.boolean(),
  disabled: z.boolean(),
  createdAt: isoDate,
});
export type AdminUser = z.infer<typeof adminUserSchema>;

export const updateAdminUserBody = z.object({ instanceRole, disabled: z.boolean() }).partial();

export const mailStatusSchema = z.object({
  enabled: z.boolean(),
  host: z.string().nullable(),
  from: z.string().nullable(),
});
export type MailStatus = z.infer<typeof mailStatusSchema>;

export const testMailBody = z.object({ to: z.email().max(254).optional() });
