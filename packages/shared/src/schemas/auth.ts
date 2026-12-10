import { z } from 'zod';
import { deviceType, passwordSchema, userSchema } from './users';

export const deviceInfo = z.object({
  name: z.string().trim().min(1).max(100).default('Navigateur'),
  type: deviceType.default('web'),
});
export type DeviceInfo = z.infer<typeof deviceInfo>;

export const registerBody = z.object({
  email: z.email().max(254),
  name: z.string().trim().min(1).max(100),
  password: passwordSchema,
  inviteToken: z.string().max(200).optional(),
  device: deviceInfo.optional(),
});
export type RegisterBody = z.infer<typeof registerBody>;

export const loginBody = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(200),
  device: deviceInfo.optional(),
});
export type LoginBody = z.infer<typeof loginBody>;

export const loginTotpBody = z.object({
  mfaToken: z.string().min(1).max(2000),
  code: z.string().trim().min(6).max(32),
});
export type LoginTotpBody = z.infer<typeof loginTotpBody>;

export const refreshBody = z
  .object({ refreshToken: z.string().max(500).optional() })
  .optional()
  .nullable();

export const authTokensResponse = z.object({
  accessToken: z.string(),
  expiresIn: z.number().int(),
  /** Only returned to native clients; web clients receive an httpOnly cookie. */
  refreshToken: z.string().optional(),
  user: userSchema,
});
export type AuthTokensResponse = z.infer<typeof authTokensResponse>;

export const mfaRequiredResponse = z.object({
  mfaRequired: z.literal(true),
  mfaToken: z.string(),
});
export type MfaRequiredResponse = z.infer<typeof mfaRequiredResponse>;

export const loginResponse = z.union([authTokensResponse, mfaRequiredResponse]);
export type LoginResponse = z.infer<typeof loginResponse>;

export const registrationMode = z.enum(['open', 'invite']);
export type RegistrationMode = z.infer<typeof registrationMode>;

export const authConfigResponse = z.object({
  needsSetup: z.boolean(),
  registrationMode,
  oidc: z.object({ enabled: z.boolean(), name: z.string() }),
  /** True when an SMTP server is configured (password reset, e-mail invitations). */
  mail: z.boolean(),
  /** Address of the draw.io editor of the "draw.io diagram" block, null without one. */
  drawioUrl: z.string().nullable(),
});
export type AuthConfigResponse = z.infer<typeof authConfigResponse>;

export const forgotPasswordBody = z.object({ email: z.email().max(254) });
export const resetPasswordBody = z.object({
  token: z.string().min(20).max(200),
  password: passwordSchema,
});
