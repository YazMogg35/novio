import { z } from 'zod';
import { deviceInfo } from './auth';
import { idSchema, isoDate } from './common';

/** WebAuthn JSON payloads are produced/consumed by SimpleWebAuthn; validated structurally there. */
export const webauthnJson = z.record(z.string(), z.unknown());

export const passkeySchema = z.object({
  id: idSchema,
  name: z.string(),
  /** "multiDevice" = synced passkey (iCloud, Google, 1Password…), "singleDevice" = hardware key. */
  deviceType: z.string(),
  backedUp: z.boolean(),
  createdAt: isoDate,
  lastUsedAt: isoDate.nullable(),
});
export type Passkey = z.infer<typeof passkeySchema>;

export const passkeyRegisterBody = z.object({
  response: webauthnJson,
  name: z.string().trim().min(1).max(100).optional(),
});

export const renamePasskeyBody = z.object({ name: z.string().trim().min(1).max(100) });

export const passkeyLoginOptionsResponse = z.object({
  challengeId: z.string(),
  options: webauthnJson,
});
export type PasskeyLoginOptions = z.infer<typeof passkeyLoginOptionsResponse>;

export const passkeyLoginBody = z.object({
  challengeId: z.string().min(10).max(100),
  response: webauthnJson,
  device: deviceInfo.optional(),
});
