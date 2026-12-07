import type { Workspace } from '@novio/shared';
import { createContext, use } from 'react';
import { useOutletContext } from 'react-router';

export interface WorkspaceOutletContext {
  workspace: Workspace;
  sidebarCollapsed: boolean;
}

/** Same context for views rendered outside the router outlet (split view). */
export const WorkspaceContext = createContext<WorkspaceOutletContext | null>(null);

export const useWorkspaceContext = (): WorkspaceOutletContext => {
  const provided = use(WorkspaceContext);
  const outlet = useOutletContext<WorkspaceOutletContext | undefined>();
  return (provided ?? outlet)!;
};
