import { useQuery } from '@tanstack/react-query';
import type { Job } from '@novio/shared';
import { api } from './api';

const running = (job: Job | undefined) =>
  !job || job.status === 'queued' || job.status === 'running';

/** Follows an import / export job (live events refresh it; polling is a fallback). */
export function useJob(jobId: string | null) {
  return useQuery({
    queryKey: ['jobs', jobId],
    queryFn: () => api.jobs.get(jobId!),
    enabled: Boolean(jobId),
    refetchInterval: (query) => (running(query.state.data) ? 1000 : false),
  });
}

export const jobPercent = (job: Job | undefined) =>
  job && job.total > 0 ? Math.min(100, Math.round((job.progress / job.total) * 100)) : 0;

export const formatSize = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} Ko`
    : `${(bytes / 1024 / 1024).toFixed(1)} Mo`;

export async function downloadExport(job: Job) {
  const blob = await api.jobs.download(job.id);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = (job.result as { filename?: string } | null)?.filename ?? 'export.zip';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
