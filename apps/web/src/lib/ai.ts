import { useQuery } from '@tanstack/react-query';
import { api } from './api';

/** Which AI features are available to the current user (hidden entirely when disabled). */
export const useAiStatus = () =>
  useQuery({ queryKey: ['ai-status'], queryFn: () => api.ai.status(), staleTime: 60_000 });
