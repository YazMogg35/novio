import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api } from './api';
import { isLivePageQuery, keys } from './queries';
import { setServerStatus } from './sync-status';

type RealtimeEvent =
  | { type: 'pages-changed'; pageIds: string[] }
  | { type: 'workspace-changed' | 'workspaces-changed' | 'notifications-changed' | 'jobs-changed' };

function apply(qc: QueryClient, workspaceId: string, event: RealtimeEvent) {
  switch (event.type) {
    case 'pages-changed':
      for (const key of [
        keys.pages(workspaceId),
        keys.favorites(workspaceId),
        keys.trash(workspaceId),
        ['library', workspaceId],
      ]) {
        void qc.invalidateQueries({ queryKey: key });
      }
      void qc.invalidateQueries({ predicate: isLivePageQuery });
      void qc.invalidateQueries({ queryKey: ['database'] });
      void qc.invalidateQueries({ queryKey: ['journal'] });
      void qc.invalidateQueries({ queryKey: ['database-rows'] });
      break;
    case 'workspace-changed':
    case 'workspaces-changed':
      void qc.invalidateQueries({ queryKey: keys.workspaces });
      void qc.invalidateQueries({ queryKey: ['members', workspaceId] });
      void qc.invalidateQueries({ queryKey: keys.pages(workspaceId) });
      void qc.invalidateQueries({ queryKey: ['page-properties', workspaceId] });
      void qc.invalidateQueries({ queryKey: ['collections', workspaceId] });
      break;
    case 'jobs-changed':
      void qc.invalidateQueries({ queryKey: ['jobs'] });
      break;
    case 'notifications-changed':
      void qc.invalidateQueries({ queryKey: ['notifications', workspaceId] });
      break;
  }
}

/** Waits before reconnecting, cut short when the network comes back. */
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener('online', done);
  });

/**
 * Keeps an SSE stream (`/api/events`) open for the current workspace and refreshes the affected
 * queries when other people (or other devices) change something. Read with fetch() so that the
 * access token travels in the Authorization header; reconnects with backoff.
 */
export function useRealtime(workspaceId: string) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!workspaceId) return;
    let stopped = false;
    let controller: AbortController | null = null;
    let delay = 1000;
    let connectedBefore = false;

    const run = async () => {
      while (!stopped) {
        controller = new AbortController();
        try {
          const token = await api.ensureAccessToken();
          if (!token) throw new Error('unauthenticated');
          const res = await fetch(`${api.baseUrl}/api/events?workspaceId=${workspaceId}`, {
            headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
            signal: controller.signal,
          });
          if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
          setServerStatus('connected');
          // Events may have been missed while disconnected.
          if (connectedBefore) {
            apply(qc, workspaceId, { type: 'pages-changed', pageIds: [] });
            apply(qc, workspaceId, { type: 'notifications-changed' });
          }
          connectedBefore = true;
          delay = 1000;
          const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += value;
            let end: number;
            while ((end = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              const data = block
                .split('\n')
                .filter((l) => l.startsWith('data: '))
                .map((l) => l.slice(6))
                .join('\n');
              if (!data) continue;
              try {
                const event = JSON.parse(data) as RealtimeEvent;
                if (event.type) apply(qc, workspaceId, event);
              } catch {
                /* ignore malformed events */
              }
            }
          }
        } catch {
          if (stopped) return;
        }
        // Stream closed or server unreachable: shown as offline until the next connection.
        setServerStatus('disconnected');
        await sleep(delay);
        delay = Math.min(delay * 2, 30_000);
      }
    };
    void run();
    return () => {
      stopped = true;
      controller?.abort();
      setServerStatus('connecting');
    };
  }, [workspaceId, qc]);
}
