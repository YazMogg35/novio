import { useSyncExternalStore } from 'react';

/** Prefix of the IndexedDB databases holding page documents (y-indexeddb). */
export const LOCAL_DOC_PREFIX = 'novio-doc:';

export async function registerServiceWorker(): Promise<void> {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  const { registerSW } = await import('virtual:pwa-register');
  registerSW({
    immediate: true,
    // An installed app can stay open for days: look for a new version when it comes back to the
    // foreground and every 30 minutes (autoUpdate then reloads the page on the new version).
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () => {
        if (navigator.onLine) void registration.update().catch(() => {});
      };
      setInterval(check, 30 * 60_000);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
    },
  });
}

// --- Online / offline ---------------------------------------------------------------------------

function subscribeOnline(cb: () => void) {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
}

export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

// --- Installation -------------------------------------------------------------------------------

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let installEvent: BeforeInstallPromptEvent | null = null;
const installListeners = new Set<() => void>();
const notifyInstall = () => installListeners.forEach((l) => l());

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e as BeforeInstallPromptEvent;
    notifyInstall();
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    notifyInstall();
  });
}

/** Returns a function that shows the browser's install prompt, or null when unavailable. */
export function useInstallPrompt(): (() => Promise<void>) | null {
  const available = useSyncExternalStore(
    (cb) => {
      installListeners.add(cb);
      return () => installListeners.delete(cb);
    },
    () => installEvent !== null,
    () => false,
  );
  if (!available) return null;
  return async () => {
    const e = installEvent;
    if (!e) return;
    await e.prompt();
    await e.userChoice;
    installEvent = null;
    notifyInstall();
  };
}

// --- Logout -------------------------------------------------------------------------------------

/** Removes everything kept for offline use (API responses, files, page documents). */
export async function clearOfflineData(): Promise<void> {
  try {
    if ('caches' in window) {
      for (const name of await caches.keys()) {
        if (name.startsWith('novio-')) await caches.delete(name);
      }
    }
    const dbs = (await indexedDB.databases?.()) ?? [];
    await Promise.all(
      dbs
        .filter((db) => db.name?.startsWith(LOCAL_DOC_PREFIX) || db.name === 'novio-recordings')
        .map(
          (db) =>
            new Promise<void>((resolve) => {
              const req = indexedDB.deleteDatabase(db.name!);
              req.onsuccess = req.onerror = req.onblocked = () => resolve();
            }),
        ),
    );
  } catch {
    /* best effort */
  }
}
