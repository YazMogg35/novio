import { hash, verify } from '@node-rs/argon2';

/** Algorithm.Argon2id (ambient const enum, not importable with verbatimModuleSyntax). */
const ARGON2ID = 2;

// OWASP recommended Argon2id parameters (19 MiB, 2 iterations).
const options = { algorithm: ARGON2ID, memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export const hashPassword = (password: string) => hash(password, options);

export async function verifyPassword(hashed: string, password: string): Promise<boolean> {
  try {
    return await verify(hashed, password);
  } catch {
    return false;
  }
}

/** Hash used to keep login timing identical when the account does not exist. */
let dummyHash: Promise<string> | undefined;
export const getDummyHash = () => (dummyHash ??= hashPassword('novio-dummy-password'));
