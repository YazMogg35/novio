import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

const KEY_VERSION = 1;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

/** Accepts a 32-byte key encoded as base64 (44 chars) or hex (64 chars). */
export function parseMasterKey(raw: string): Buffer {
  const value = raw.trim();
  const key = /^[0-9a-f]{64}$/i.test(value)
    ? Buffer.from(value, 'hex')
    : Buffer.from(value, 'base64');
  if (key.length !== 32) {
    throw new Error(
      'MASTER_KEY doit faire 32 octets (base64 ou hex). Générez-la avec : openssl rand -base64 32',
    );
  }
  return key;
}

/**
 * AES-256-GCM authenticated encryption for secrets stored in the database
 * (TOTP secrets, AI provider API keys). Layout: version(1) | iv(12) | tag(16) | ciphertext.
 */
export class SecretBox {
  constructor(private readonly key: Buffer) {}

  encrypt(plaintext: string): Buffer {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from([KEY_VERSION]), iv, cipher.getAuthTag(), ciphertext]);
  }

  decrypt(payload: Buffer): string {
    if (payload.length < 1 + IV_LENGTH + TAG_LENGTH || payload[0] !== KEY_VERSION) {
      throw new Error('Format de secret chiffré invalide');
    }
    const iv = payload.subarray(1, 1 + IV_LENGTH);
    const tag = payload.subarray(1 + IV_LENGTH, 1 + IV_LENGTH + TAG_LENGTH);
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(payload.subarray(1 + IV_LENGTH + TAG_LENGTH)),
      decipher.final(),
    ]).toString('utf8');
  }
}

export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export const hmac = (key: string | Buffer, value: string) =>
  createHmac('sha256', key).update(value).digest('base64url');
