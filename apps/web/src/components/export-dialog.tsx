import { useMutation } from '@tanstack/react-query';
import type { ExportResult, Job } from '@novio/shared';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { errorMessage } from '@/lib/api';
import { downloadExport, formatSize, jobPercent, useJob } from '@/lib/jobs';
import { ProgressBar } from './progress';

/** Starts a Markdown export (page or workspace), follows it and offers the download. */
export function ExportDialog({
  open,
  onOpenChange,
  start,
  withSubpagesOption,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  start: (includeSubpages: boolean) => Promise<Job>;
  withSubpagesOption: boolean;
}) {
  const { t } = useTranslation();
  const [includeSubpages, setIncludeSubpages] = useState(true);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const launch = useMutation({
    mutationFn: () => start(includeSubpages),
    onSuccess: (j) => setJobId(j.id),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const status = job.data?.status;
  const result = status === 'done' ? (job.data!.result as ExportResult) : null;
  const close = (o: boolean) => {
    onOpenChange(o);
    if (!o) setJobId(null);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent title={t('exporter.title')}>
        {!jobId ? (
          <div className="space-y-4">
            {withSubpagesOption && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={includeSubpages}
                  onChange={(e) => setIncludeSubpages(e.target.checked)}
                />
                {t('exporter.subpages')}
              </label>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => close(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={() => launch.mutate()} disabled={launch.isPending}>
                {t('exporter.start')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4" aria-live="polite">
            {(status === 'queued' || status === 'running' || !status) && (
              <>
                <p className="text-sm">{t('exporter.running')}</p>
                <ProgressBar value={jobPercent(job.data)} label={t('exporter.running')} />
              </>
            )}
            {status === 'failed' && (
              <p role="alert" className="text-sm text-destructive">
                {t('exporter.failed')} : {job.data?.error}
              </p>
            )}
            {result && (
              <>
                <p className="text-sm" role="status">
                  <span className="font-medium">{t('exporter.done')}</span> —{' '}
                  {t('exporter.summary', {
                    pages: result.pages,
                    files: result.files,
                    size: formatSize(result.size),
                  })}
                </p>
                <Button
                  onClick={() =>
                    void downloadExport(job.data!).catch((err: unknown) =>
                      toast.error(errorMessage(err)),
                    )
                  }
                >
                  <Download />
                  {t('exporter.download')} ({result.filename})
                </Button>
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
