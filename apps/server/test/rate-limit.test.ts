import { describe, expect, it } from 'vitest';
import { setupTestApp } from './helpers';

const env = setupTestApp({ RATE_LIMIT_AUTH_PER_MINUTE: '3' });

describe('rate limiting', () => {
  it('limits login attempts per IP', async () => {
    const attempt = () =>
      env.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: `x${Math.random()}@example.com`, password: 'whatever' },
      });
    for (let i = 0; i < 3; i++) expect((await attempt()).statusCode).toBe(401);
    const limited = await attempt();
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('RATE_LIMITED');
  });
});
