// In-app tabs (per workspace, kept in this browser) and the split view (second page on the right).
import { useSyncExternalStore } from 'react';

export interface Tab {
  id: string;
  path: string;
}

interface TabsState {
  workspaceId: string | null;
  tabs: Tab[];
  activeId: string | null;
  /** Page shown on the right of the split view. */
  splitPageId: string | null;
}

const key = (ws: string) => `novio-tabs:${ws}`;
let state: TabsState = { workspaceId: null, tabs: [], activeId: null, splitPageId: null };
const listeners = new Set<() => void>();
const newId = () => Math.random().toString(36).slice(2, 10);

function set(patch: Partial<TabsState>) {
  state = { ...state, ...patch };
  if (state.workspaceId && ('tabs' in patch || 'activeId' in patch)) {
    try {
      localStorage.setItem(
        key(state.workspaceId),
        JSON.stringify({ tabs: state.tabs, activeId: state.activeId }),
      );
    } catch {
      /* storage unavailable */
    }
  }
  listeners.forEach((l) => l());
}

export const tabs = {
  /** Loads the tabs of a workspace and makes sure the current location is in the active tab. */
  sync(workspaceId: string, path: string) {
    if (state.workspaceId !== workspaceId) {
      let saved: { tabs: Tab[]; activeId: string | null } = { tabs: [], activeId: null };
      try {
        saved = JSON.parse(localStorage.getItem(key(workspaceId)) ?? 'null') ?? saved;
      } catch {
        /* ignore */
      }
      state = {
        ...state,
        workspaceId,
        tabs: saved.tabs ?? [],
        activeId: saved.activeId,
        splitPageId: null,
      };
    }
    const active = state.tabs.find((t) => t.id === state.activeId);
    if (!active) {
      const tab = { id: newId(), path };
      set({ tabs: [...state.tabs, tab], activeId: tab.id });
    } else if (active.path !== path) {
      set({ tabs: state.tabs.map((t) => (t.id === active.id ? { ...t, path } : t)) });
    }
  },
  /** Opens `path` in a new tab (after the active one) and returns it. */
  open(path: string): Tab {
    const tab = { id: newId(), path };
    const index = state.tabs.findIndex((t) => t.id === state.activeId);
    const list = [...state.tabs];
    list.splice(index + 1, 0, tab);
    set({ tabs: list, activeId: tab.id });
    return tab;
  },
  activate(id: string) {
    set({ activeId: id });
  },
  /** Closes a tab; returns the tab that becomes active (if the closed one was active). */
  close(id: string): Tab | null {
    const index = state.tabs.findIndex((t) => t.id === id);
    const list = state.tabs.filter((t) => t.id !== id);
    if (list.length === 0) return null;
    if (state.activeId !== id) {
      set({ tabs: list });
      return null;
    }
    const next = list[Math.min(index, list.length - 1)]!;
    set({ tabs: list, activeId: next.id });
    return next;
  },
  split(pageId: string | null) {
    set({ splitPageId: pageId });
  },
};

export function useTabs(): TabsState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => state,
    () => state,
  );
}
