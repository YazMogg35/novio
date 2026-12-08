import { useSyncExternalStore } from 'react';

/** Connection to the server, as seen by the real-time stream (`/api/events`). */
export type ServerStatus = 'connecting' | 'connected' | 'disconnected';

/** A document open in an editor: its collaboration socket and the edits the server has not acknowledged. */
export interface DocSyncState {
  status: 'connecting' | 'connected' | 'disconnected';
  unsynced: number;
}

export interface SyncSnapshot {
  server: ServerStatus;
  docs: DocSyncState[];
  /** Last time everything was on the server (ms), null before the first sync. */
  lastSyncedAt: number | null;
}

let server: ServerStatus = 'connecting';
const docs = new Map<string, DocSyncState>();
let snapshot: SyncSnapshot = { server, docs: [], lastSyncedAt: null };
const listeners = new Set<() => void>();

function publish() {
  const list = [...docs.values()];
  const synced =
    server === 'connected' && list.every((d) => d.status === 'connected' && d.unsynced === 0);
  snapshot = {
    server,
    docs: list,
    lastSyncedAt: synced ? Date.now() : snapshot.lastSyncedAt,
  };
  for (const listener of listeners) listener();
}

export function setServerStatus(status: ServerStatus) {
  if (status === server) return;
  server = status;
  publish();
}

/** Reported by each open editor (`key` = editor instance); null when it closes. */
export function setDocSyncState(key: string, state: DocSyncState | null) {
  if (state) docs.set(key, state);
  else docs.delete(key);
  publish();
}

export function useSyncSnapshot(): SyncSnapshot {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshot,
    () => snapshot,
  );
}

export type SyncState = 'synced' | 'syncing' | 'connecting' | 'offline';

/**
 * Overall state shown at the top of a page: offline (no network or server unreachable), connecting,
 * syncing (edits or changes not yet acknowledged by the server) or synced.
 */
export function syncState(
  sync: Pick<SyncSnapshot, 'server' | 'docs'>,
  online: boolean,
  pendingChanges: number,
): SyncState {
  if (!online || sync.server === 'disconnected') return 'offline';
  if (sync.server === 'connecting' || sync.docs.some((d) => d.status !== 'connected'))
    return 'connecting';
  if (pendingChanges > 0 || sync.docs.some((d) => d.unsynced > 0)) return 'syncing';
  return 'synced';
}
