// Device storage: app settings (JSON file), refresh token (secure store), offline cache (files).
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import type { Database, DbRow, PageSummary, User, Workspace } from '@novio/shared';
import { serverKey } from './logic';

export interface AppSettings {
  serverUrl: string | null;
  biometricLock: boolean;
  lastWorkspaceId: string | null;
}

const DEFAULTS: AppSettings = { serverUrl: null, biometricLock: false, lastWorkspaceId: null };
const root = new Directory(Paths.document, 'novio');
const settingsFile = new File(root, 'settings.json');

function ensureDir(dir: Directory) {
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
}

function readJson<T>(file: File): T | null {
  try {
    return file.exists ? (JSON.parse(file.textSync()) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(file: File, value: unknown) {
  ensureDir(file.parentDirectory);
  if (!file.exists) file.create();
  file.writeSync(JSON.stringify(value));
}

export function loadSettings(): AppSettings {
  return { ...DEFAULTS, ...readJson<Partial<AppSettings>>(settingsFile) };
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...loadSettings(), ...patch };
  writeJson(settingsFile, next);
  return next;
}

// --- Refresh token (Keychain / Keystore) ----------------------------------------------------------

const tokenKey = (serverUrl: string) => `refresh_${serverKey(serverUrl)}`;
const secureOptions: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
};

export function refreshTokenStore(serverUrl: string) {
  return {
    get: () => SecureStore.getItemAsync(tokenKey(serverUrl), secureOptions),
    set: async (token: string | null) => {
      if (token) await SecureStore.setItemAsync(tokenKey(serverUrl), token, secureOptions);
      else await SecureStore.deleteItemAsync(tokenKey(serverUrl), secureOptions);
    },
  };
}

// --- Offline cache (per server) ------------------------------------------------------------------

export interface CachedPage {
  title: string;
  workspaceId: string;
  readOnly: boolean;
  kind?: PageSummary['kind'];
  parentId?: string | null;
  /** Values of the workspace properties (tags…). */
  values?: PageSummary['values'];
}

export class OfflineCache {
  private readonly dir: Directory;
  private readonly docs: Directory;

  constructor(serverUrl: string) {
    this.dir = new Directory(root, 'cache', serverKey(serverUrl));
    this.docs = new Directory(this.dir, 'docs');
  }

  user = {
    get: () => readJson<User>(new File(this.dir, 'user.json')),
    set: (user: User) => writeJson(new File(this.dir, 'user.json'), user),
  };

  workspaces = {
    get: () => readJson<Workspace[]>(new File(this.dir, 'workspaces.json')),
    set: (list: Workspace[]) => writeJson(new File(this.dir, 'workspaces.json'), list),
  };

  /** Small JSON documents (workspace page properties, collections…). */
  json = {
    get: <T>(name: string) => readJson<T>(new File(this.dir, `${name}.json`)),
    set: (name: string, value: unknown) => writeJson(new File(this.dir, `${name}.json`), value),
  };

  pages = {
    get: (workspaceId: string) =>
      readJson<PageSummary[]>(new File(this.dir, `pages-${workspaceId}.json`)),
    set: (workspaceId: string, list: PageSummary[]) =>
      writeJson(new File(this.dir, `pages-${workspaceId}.json`), list),
  };

  page = {
    get: (pageId: string) => readJson<CachedPage>(new File(this.docs, `${pageId}.json`)),
    set: (pageId: string, meta: CachedPage) =>
      writeJson(new File(this.docs, `${pageId}.json`), meta),
  };

  database = {
    get: (pageId: string) =>
      readJson<{ schema: Database; rows: DbRow[] }>(new File(this.docs, `${pageId}.db.json`)),
    set: (pageId: string, value: { schema: Database; rows: DbRow[] }) =>
      writeJson(new File(this.docs, `${pageId}.db.json`), value),
  };

  /** Yjs state of a page, base64 (written by the embedded editor). */
  docState = {
    get: (pageId: string): string | null => {
      const file = new File(this.docs, `${pageId}.ydoc`);
      try {
        return file.exists ? file.textSync() : null;
      } catch {
        return null;
      }
    },
    set: (pageId: string, base64: string) => {
      ensureDir(this.docs);
      const file = new File(this.docs, `${pageId}.ydoc`);
      if (!file.exists) file.create();
      file.writeSync(base64);
    },
    remove: (pageId: string) => {
      const file = new File(this.docs, `${pageId}.ydoc`);
      if (file.exists) file.delete();
    },
  };

  clear() {
    if (this.dir.exists) this.dir.delete();
  }
}
