// State of the right-hand assistant panel, shared by the layout, the page view and the editor.
import { useSyncExternalStore } from 'react';

export type AssistantTab = 'ai' | 'outline';

export interface OutlineHeading {
  id: string;
  level: number;
  text: string;
}

interface AssistantState {
  open: boolean;
  tab: AssistantTab;
  /** Page shown in the main area (context of the conversation, source of the outline). */
  page: { id: string; title: string } | null;
  headings: OutlineHeading[];
}

const OPEN_KEY = 'novio-assistant-open';
let state: AssistantState = {
  open: (() => {
    try {
      return localStorage.getItem(OPEN_KEY) === '1';
    } catch {
      return false;
    }
  })(),
  tab: 'ai',
  page: null,
  headings: [],
};
const listeners = new Set<() => void>();

function set(patch: Partial<AssistantState>) {
  state = { ...state, ...patch };
  if ('open' in patch) {
    try {
      localStorage.setItem(OPEN_KEY, state.open ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  }
  listeners.forEach((l) => l());
}

export const assistant = {
  isOpen: () => state.open,
  show: (tab?: AssistantTab) => set({ open: true, ...(tab ? { tab } : {}) }),
  hide: () => set({ open: false }),
  toggle: (tab: AssistantTab) =>
    set(state.open && state.tab === tab ? { open: false } : { open: true, tab }),
  setTab: (tab: AssistantTab) => set({ tab }),
  setPage: (page: AssistantState['page']) => set({ page, headings: [] }),
  clearPage: (id: string) => {
    if (state.page?.id === id) set({ page: null, headings: [] });
  },
  setHeadings: (pageId: string, headings: OutlineHeading[]) => {
    if (state.page?.id !== pageId) return;
    const same =
      headings.length === state.headings.length &&
      headings.every((h, i) => {
        const o = state.headings[i]!;
        return h.id === o.id && h.level === o.level && h.text === o.text;
      });
    if (!same) set({ headings });
  },
};

export function useAssistant(): AssistantState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => state,
    () => state,
  );
}
