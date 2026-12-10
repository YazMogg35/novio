import { z } from 'zod';
import { dbView } from './databases';
import { idSchema, isoDate } from './common';

export const instanceRole = z.enum(['admin', 'member']);
export type InstanceRole = z.infer<typeof instanceRole>;

export const themePreference = z.enum(['system', 'light', 'dark']);
export const locale = z.enum(['fr', 'en']);

/** Personal preferences, stored on the server (synced between devices). */
export const userPreferences = z.object({
  /** Template used for new journal entries, per workspace. */
  journalTemplates: z.record(z.string(), idSchema.nullable()).optional(),
  /** Last view of "All pages" (filters, sorts, layout). */
  allPagesView: dbView.optional(),
  /** Meeting recordings: what the AI adds to the transcript. */
  meetings: z
    .object({
      summary: z.boolean(),
      tasks: z.boolean(),
      /** Spoken language ("auto" = detected). */
      language: z.string().max(10),
    })
    .partial()
    .optional(),
  editor: z
    .object({
      font: z.enum(['sans', 'serif', 'mono']),
      /** Former setting (true = full width), read when `width` is not set. */
      fullWidth: z.boolean(),
      /** Default width of the pages (each page may set its own). */
      width: z.enum(['normal', 'wide', 'full']),
      spellcheck: z.boolean(),
    })
    .partial()
    .optional(),
});
export type UserPreferences = z.infer<typeof userPreferences>;

export const userSchema = z.object({
  id: idSchema,
  email: z.string(),
  name: z.string(),
  instanceRole,
  locale,
  theme: themePreference,
  totpEnabled: z.boolean(),
  hasPassword: z.boolean(),
  preferences: userPreferences,
  createdAt: isoDate,
});
export type User = z.infer<typeof userSchema>;

export const updateMeBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    locale,
    theme: themePreference,
    /** Merged into the stored preferences (top-level keys replaced). */
    preferences: userPreferences,
  })
  .partial();
export type UpdateMeBody = z.infer<typeof updateMeBody>;

export const passwordSchema = z
  .string()
  .min(10, 'Le mot de passe doit contenir au moins 10 caractères')
  .max(200);

export const changePasswordBody = z.object({
  currentPassword: z.string().max(200).optional(),
  newPassword: passwordSchema,
});
export type ChangePasswordBody = z.infer<typeof changePasswordBody>;

export const deviceType = z.enum(['web', 'ios', 'android', 'mcp']);
export type DeviceType = z.infer<typeof deviceType>;

export const sessionSchema = z.object({
  id: idSchema,
  deviceName: z.string(),
  deviceType,
  userAgent: z.string().nullable(),
  ip: z.string().nullable(),
  createdAt: isoDate,
  lastUsedAt: isoDate,
  current: z.boolean(),
});
export type Session = z.infer<typeof sessionSchema>;

export const totpSetupResponse = z.object({
  secret: z.string(),
  otpauthUrl: z.string(),
});
export type TotpSetupResponse = z.infer<typeof totpSetupResponse>;

/**
 * Adding a way to sign in (two-factor setup, passkey) asks for the password again when the account
 * has one: a stolen session alone must not be enough to keep the account.
 */
export const confirmPasswordBody = z
  .object({ password: z.string().max(200).optional() })
  .optional();
export const totpCodeBody = z.object({ code: z.string().trim().min(6).max(32) });
export const totpEnableResponse = z.object({ recoveryCodes: z.array(z.string()) });
export const recoveryCodesStatus = z.object({ remaining: z.number().int() });
export const totpDisableBody = z.object({
  code: z.string().trim().min(6).max(32),
  password: z.string().max(200).optional(),
});
