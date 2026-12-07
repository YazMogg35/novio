// Keeps pages available offline without opening them: their API responses go through the service
// worker (cached) and their document is synchronized once into IndexedDB (y-indexeddb).
import { HocuspocusProvider } from '@hocuspocus/provider';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import { pageDocumentName } from '@novio/shared';
import { api, ApiError } from './api';
import { LOCAL_DOC_PREFIX } from './pwa';
import { wasRemoved } from './queries';

/** Key of the y-indexeddb custom store set once the document was synchronized with the server. */
export const SYNCED_MARKER = 'novio-synced';

/** WebSocket URL of the collaboration server (same host as the API). */
export function collabUrl(): string {
  const base = new URL(api.baseUrl || location.origin, location.href);
  return `${base.protocol === 'https:' ? 'wss' : 'ws'}://${base.host}/collab`;
}

const done = new Set<string>();
/** Pages currently asked for: one closed or deleted meanwhile is skipped. */
let wanted = new Set<string>();
let queue: Promise<void> = Promise.resolve();

/** Makes these pages readable and editable offline (one at a time, in the background). */
export function keepOffline(pageIds: string[]): void {
  wanted = new Set(pageIds);
  for (const id of pageIds) {
    if (done.has(id)) continue;
    done.add(id);
    queue = queue
      .then(async () => {
        if (wanted.has(id) && !wasRemoved(id)) await keepPage(id);
        else done.delete(id);
      })
      .catch((err: unknown) => {
        // Deleted or no longer shared: nothing to keep. Otherwise retried next time (back online…).
        if (!(err instanceof ApiError && (err.status === 404 || err.status === 403)))
          done.delete(id);
      });
  }
}

async function keepPage(id: string): Promise<void> {
  if (!navigator.onLine) throw new Error('offline');
  const page = await api.pages.get(id);
  await api.pages.backlinks(id).catch(() => undefined);
  const databaseId =
    page.kind === 'database' ? page.id : page.kind === 'db_row' ? page.parentId : null;
  if (databaseId) {
    await Promise.all([api.databases.get(databaseId), api.databases.rows(databaseId)]);
  }
  if (page.kind === 'page' || page.kind === 'db_row') await keepDocument(id);
}

async function keepDocument(id: string): Promise<void> {
  const doc = new Y.Doc();
  const local = new IndexeddbPersistence(LOCAL_DOC_PREFIX + id, doc);
  try {
    await local.whenSynced;
    if ((await local.get(SYNCED_MARKER)) === 1) return;
    const provider = new HocuspocusProvider({
      url: collabUrl(),
      name: pageDocumentName(id),
      document: doc,
      token: async () => (await api.ensureAccessToken()) ?? '',
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), 20_000);
        provider.on('synced', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      await local.set(SYNCED_MARKER, 1);
    } finally {
      provider.destroy();
    }
  } finally {
    await local.destroy();
    doc.destroy();
  }
}
