import { and, eq, isNull } from 'drizzle-orm';
import { recoveryCodes } from '@novio/db';
import type { AppContext } from '../../context';
import { sha256 } from '../../lib/crypto';
import { normalizeRecoveryCode, TOTP_PERIOD, verifyTotp } from '../../lib/totp';
import type { UserRow } from '../users';

/** Verifies a TOTP code (single use per time step) or consumes a recovery code. */
export async function verifySecondFactor(
  ctx: AppContext,
  user: UserRow,
  code: string,
): Promise<boolean> {
  if (!user.totpSecretEnc) return false;
  const trimmed = code.trim();
  if (/^\d{6}$/.test(trimmed.replace(/\s+/g, ''))) {
    const step = verifyTotp(ctx.secrets.decrypt(user.totpSecretEnc), trimmed);
    if (step === null) return false;
    const fresh = await ctx.redis.set(
      `totp-used:${user.id}:${step}`,
      '1',
      'EX',
      TOTP_PERIOD * 3,
      'NX',
    );
    return fresh === 'OK';
  }
  const normalized = normalizeRecoveryCode(trimmed);
  if (normalized.length !== 10) return false;
  const used = await ctx.db
    .update(recoveryCodes)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(recoveryCodes.userId, user.id),
        eq(recoveryCodes.codeHash, sha256(normalized)),
        isNull(recoveryCodes.usedAt),
      ),
    )
    .returning({ id: recoveryCodes.id });
  return used.length > 0;
}
