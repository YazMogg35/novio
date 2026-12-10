import { useQuery } from '@tanstack/react-query';
import { api } from './api';

/**
 * The draw.io editor is only opened from the web app: the page embedded in the mobile app shows
 * diagrams as images (its security policy frames nothing).
 */
let editing = false;
export const enableDrawioEditing = () => {
  editing = true;
};

/** Address of the draw.io editor (server setting DRAWIO_URL), null when diagrams cannot be edited here. */
export function useDrawioUrl(): string | null {
  const config = useQuery({
    queryKey: ['auth-config'],
    queryFn: () => api.auth.config(),
    enabled: editing,
    staleTime: Infinity,
  });
  return editing ? (config.data?.drawioUrl ?? null) : null;
}
