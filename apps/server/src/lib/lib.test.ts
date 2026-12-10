import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { parseMasterKey, SecretBox } from './crypto';
import { hashPassword, verifyPassword } from './password';
import { slugify } from './slug';
import { base32Decode, base32Encode, generateTotp, verifyTotp } from './totp';
import { parseRefreshToken } from './tokens';

describe('SecretBox (AES-256-GCM)', () => {
  const box = new SecretBox(parseMasterKey(Buffer.alloc(32, 1).toString('base64')));

  it('round-trips and uses a random IV', () => {
    const a = box.encrypt('sk-secret');
    const b = box.encrypt('sk-secret');
    expect(a.equals(b)).toBe(false);
    expect(box.decrypt(a)).toBe('sk-secret');
  });

  it('rejects tampered ciphertexts', () => {
    const payload = box.encrypt('sk-secret');
    payload[payload.length - 1]! ^= 1;
    expect(() => box.decrypt(payload)).toThrow();
  });

  it('rejects a key with the wrong size', () => {
    expect(() => parseMasterKey('dG9vLXNob3J0')).toThrow(/32 octets/);
    expect(parseMasterKey('ab'.repeat(32))).toHaveLength(32);
  });
});

describe('TOTP (RFC 6238)', () => {
  // RFC 6238 test secret "12345678901234567890" (SHA-1), T = 59s → 94287082 (8 digits) → 287082.
  const secret = base32Encode(Buffer.from('12345678901234567890'));

  it('matches the RFC test vector', () => {
    expect(generateTotp(secret, 59_000)).toBe('287082');
  });

  it('accepts ±1 step of drift only', () => {
    const now = 1_700_000_000_000;
    const code = generateTotp(secret, now);
    expect(verifyTotp(secret, code, now + 30_000)).not.toBeNull();
    expect(verifyTotp(secret, code, now + 90_000)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now)).toBeNull();
  });

  it('base32 round-trips', () => {
    const buf = Buffer.from([0, 1, 2, 250, 255, 128, 64]);
    expect(base32Decode(base32Encode(buf)).equals(buf)).toBe(true);
  });
});

describe('passwords', () => {
  it('hashes with argon2id and verifies', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'correct horse battery')).toBe(true);
    expect(await verifyPassword(hash, 'wrong')).toBe(false);
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false);
  });
});

describe('misc', () => {
  it('parses refresh tokens', () => {
    const id = '0192f3c4-1111-7000-8000-000000000000';
    expect(parseRefreshToken(`${id}.abcdefghijklmnopqrstuvwxyz`)).toEqual({
      sessionId: id,
      secret: 'abcdefghijklmnopqrstuvwxyz',
    });
    expect(parseRefreshToken('garbage')).toBeNull();
  });

  it('slugifies French names', () => {
    expect(slugify('Espace de Hélène & Co')).toBe('espace-de-helene-co');
  });

  it('validates configuration with readable errors', () => {
    expect(() => loadConfig({ PUBLIC_URL: 'nope' })).toThrow(/Configuration invalide/);
    // Placeholder secrets left as they are would be known to everyone.
    const base = {
      PUBLIC_URL: 'https://notes.example.com',
      DATABASE_URL: 'postgres://novio:secret@db/novio',
      REDIS_URL: 'redis://x',
      MASTER_KEY: 'k',
    };
    expect(() =>
      loadConfig({ ...base, JWT_SECRET: 'change-me-with-at-least-32-random-characters' }),
    ).toThrow(/JWT_SECRET est une valeur d’exemple/);
    expect(() =>
      loadConfig({
        ...base,
        JWT_SECRET: 'x'.repeat(32),
        DATABASE_URL: 'postgres://novio:change-me@db/novio',
      }),
    ).toThrow(/PostgreSQL/);
    const c = loadConfig({
      PUBLIC_URL: 'https://notes.example.com/',
      DATABASE_URL: 'postgres://x',
      REDIS_URL: 'redis://x',
      JWT_SECRET: 'x'.repeat(32),
      MASTER_KEY: 'k',
      CORS_ORIGINS: 'capacitor://localhost, http://localhost:8081',
    });
    expect(c.secureCookies).toBe(true);
    // The API documentation is only served when asked for.
    expect(c.SWAGGER_ENABLED).toBe(false);
    // draw.io: online by default, one's own server, or none.
    expect(c.DRAWIO_URL).toBe('https://embed.diagrams.net');
    const drawio = (DRAWIO_URL: string) =>
      loadConfig({
        PUBLIC_URL: 'https://notes.example.com',
        DATABASE_URL: 'postgres://x',
        REDIS_URL: 'redis://x',
        JWT_SECRET: 'x'.repeat(32),
        MASTER_KEY: 'k',
        DRAWIO_URL,
      }).DRAWIO_URL;
    expect(drawio('https://drawio.example.com/')).toBe('https://drawio.example.com');
    expect(drawio('off')).toBeNull();
    expect(() => drawio('drawio.example.com')).toThrow(/DRAWIO_URL/);
    expect(c.PUBLIC_URL).toBe('https://notes.example.com');
    expect(c.corsOrigins).toEqual([
      'https://notes.example.com',
      'capacitor://localhost',
      'http://localhost:8081',
    ]);
  });
});
