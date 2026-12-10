import { ApiClient, ApiError } from '@novio/shared';
import { clearOfflineData } from './pwa';
import { deviceName } from './utils';

let onUnauthenticated: (() => void) | null = null;
export const setUnauthenticatedHandler = (fn: () => void) => {
  onUnauthenticated = fn;
};

export const api = new ApiClient({
  baseUrl: '',
  device: { name: deviceName(), type: 'web' },
  onUnauthenticated: () => onUnauthenticated?.(),
  // Session revoked from elsewhere (lost device): nothing stays readable offline in this browser.
  onSessionRevoked: () => void clearOfflineData(),
});

/** Human-readable message for any thrown error. */
export function errorMessage(err: unknown, fallback = 'Une erreur est survenue'): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export { ApiError };
