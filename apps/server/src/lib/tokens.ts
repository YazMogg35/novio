import { jwtVerify, SignJWT } from 'jose';
import type { DeviceInfo } from '@novio/shared';
import { randomToken, sha256 } from './crypto';

const ISSUER = 'novio';

export interface AccessClaims {
  userId: string;
  sessionId: string;
  role: 'admin' | 'member';
  /** Token of an MCP connection: only accepted by the MCP endpoint (see plugins/auth.ts). */
  mcp?: boolean;
}

export class TokenService {
  private readonly key: Uint8Array;

  constructor(
    secret: string,
    readonly accessTtl: number,
  ) {
    this.key = new TextEncoder().encode(secret);
  }

  signAccess(claims: AccessClaims): Promise<string> {
    return new SignJWT({
      sid: claims.sessionId,
      role: claims.role,
      ...(claims.mcp ? { mcp: true } : {}),
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.userId)
      .setIssuer(ISSUER)
      .setAudience('novio-access')
      .setIssuedAt()
      .setExpirationTime(`${this.accessTtl}s`)
      .sign(this.key);
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    const { payload } = await jwtVerify(token, this.key, {
      issuer: ISSUER,
      audience: 'novio-access',
      algorithms: ['HS256'],
    });
    if (!payload.sub || typeof payload.sid !== 'string') throw new Error('invalid token');
    return {
      userId: payload.sub,
      sessionId: payload.sid,
      role: payload.role === 'admin' ? 'admin' : 'member',
      mcp: payload.mcp === true,
    };
  }

  /** Short-lived token proving the password step succeeded, exchanged with a TOTP code. */
  signMfa(userId: string, device: DeviceInfo): Promise<string> {
    return new SignJWT({ device })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuer(ISSUER)
      .setAudience('novio-mfa')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(this.key);
  }

  async verifyMfa(token: string): Promise<{ userId: string; device: DeviceInfo }> {
    const { payload } = await jwtVerify(token, this.key, {
      issuer: ISSUER,
      audience: 'novio-mfa',
      algorithms: ['HS256'],
    });
    if (!payload.sub) throw new Error('invalid token');
    return { userId: payload.sub, device: payload.device as DeviceInfo };
  }
}

/** Refresh tokens are `<sessionId>.<secret>`; only sha256(secret) is persisted. */
export function newRefreshSecret() {
  const secret = randomToken(32);
  return { secret, hash: sha256(secret) };
}

export function formatRefreshToken(sessionId: string, secret: string) {
  return `${sessionId}.${secret}`;
}

export function parseRefreshToken(token: string): { sessionId: string; secret: string } | null {
  const idx = token.indexOf('.');
  if (idx <= 0) return null;
  const sessionId = token.slice(0, idx);
  const secret = token.slice(idx + 1);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId) ||
    secret.length < 20
  )
    return null;
  return { sessionId, secret };
}
