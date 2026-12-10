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

/** `password`: asked again by the server when the account has one. */
export async function registerPasskey(name: string, password?: string) {
  const options = await api.me.passkeyRegistrationOptions(password);
  const response = await startRegistration({ optionsJSON: options as never });
  return api.me.registerPasskey(response, name);
}
