// Messages exchanged between the mobile app (React Native) and the editor it embeds in a WebView.
// Native → web: `window.__novioReceive(message)` (injected JavaScript).
// Web → native: `window.ReactNativeWebView.postMessage(JSON.stringify(message))`.
import type { User } from './schemas/users';

export type EmbedTheme = 'light' | 'dark';
export type EmbedConnectionStatus = 'connecting' | 'connected' | 'disconnected';

export interface EmbedInit {
  type: 'init';
  pageId: string;
  workspaceId: string;
  title: string;
  readOnly: boolean;
  theme: EmbedTheme;
  locale: string;
  user: User;
  /** Last saved Yjs state of the page (base64), shown offline and merged on reconnection. */
  state: string | null;
  /** Whether the device was online when the page was opened. */
  online: boolean;
  /** "whiteboard": the drawing instead of the text editor (absent: a page). */
  kind?: 'page' | 'whiteboard';
}

export type NativeToEmbed =
  | EmbedInit
  | { type: 'token'; requestId: number; token: string | null }
  | { type: 'theme'; theme: EmbedTheme }
  | { type: 'online'; online: boolean };

export type EmbedToNative =
  | { type: 'ready' }
  | { type: 'token-request'; requestId: number; force: boolean }
  /** Full Yjs state of the page (base64), to keep for offline use. */
  | { type: 'state'; pageId: string; state: string }
  | { type: 'status'; status: EmbedConnectionStatus }
  | { type: 'title'; pageId: string; title: string }
  /** Whether the page is empty (no title, no content), sent as soon as it changes. */
  | { type: 'empty'; pageId: string; empty: boolean }
  | { type: 'open-page'; pageId: string }
  | { type: 'error'; message: string };

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64 encoding without Buffer / btoa (works in React Native and browsers). */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  if (i < bytes.length) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8);
    out += B64[n >> 18]! + B64[(n >> 12) & 63]!;
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63]! + '=' : '==';
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (B64.indexOf(clean[i]!) << 18) |
      (B64.indexOf(clean[i + 1]!) << 12) |
      ((clean[i + 2] ? B64.indexOf(clean[i + 2]!) : 0) << 6) |
      (clean[i + 3] ? B64.indexOf(clean[i + 3]!) : 0);
    out[o++] = n >> 16;
    if (clean[i + 2]) out[o++] = (n >> 8) & 255;
    if (clean[i + 3]) out[o++] = n & 255;
  }
  return out.subarray(0, o);
}
