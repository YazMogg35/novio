import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import { api } from './api';

/** WebAuthn only works in a secure context (https:// or localhost). */
export const passkeysAvailable = () => window.isSecureContext && browserSupportsWebAuthn();

export async function loginWithPasskey() {
  const { challengeId, options } = await api.auth.passkeyOptions();
  const response = await startAuthentication({ optionsJSON: options as never });
  return api.auth.passkeyLogin(challengeId, response);
}

export async function registerPasskey(name: string) {
  const options = await api.me.passkeyRegistrationOptions();
  const response = await startRegistration({ optionsJSON: options as never });
  return api.me.registerPasskey(response, name);
}
