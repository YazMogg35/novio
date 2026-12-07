// Answer of an editor AI action, shown in the right-hand assistant panel (desktop). The editor's
// AI panel owns the request and the document changes; the assistant panel only displays them.
import { useEffect, useSyncExternalStore } from 'react';

export interface AiDraft {
  /** What was asked ("Améliorer l'écriture", or the user's prompt). */
  label: string;
  output: string;
  status: 'streaming' | 'done' | 'error';
  error: string | null;
  /** "Replace" is offered when the action ran on a selection. */
  canReplace: boolean;
  insert: () => void;
  replace: () => void;
  retry: () => void;
  stop: () => void;
  discard: () => void;
}

let draft: AiDraft | null = null;
/** Assistant panels able to show the answer (none in the editor embedded in the mobile app). */
let hosts = 0;
const listeners = new Set<() => void>();

export const aiDraft = {
  set(next: AiDraft | null) {
    draft = next;
    listeners.forEach((l) => l());
  },
  hasHost: () => hosts > 0,
};

/** Declares a place that displays the answer while the calling component is mounted. */
export function useAiDraftHost() {
  useEffect(() => {
    hosts++;
    return () => {
      hosts--;
    };
  }, []);
}

export function useAiDraft(): AiDraft | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => draft,
    () => draft,
  );
}
