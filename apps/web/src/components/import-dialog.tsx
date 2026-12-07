import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ImportReport } from '@novio/shared';
import { FileUp } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { api, errorMessage } from '@/lib/api';
import { jobPercent, useJob } from '@/lib/jobs';
import { keys } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { ProgressBar } from './progress';

const ACCEPT = '.md,.markdown,.zip,text/markdown,application/zip';

export function ImportDialog({
  workspaceId,
  parent,
  allowShared,
  open,
  onOpenChange,
}: {
  workspaceId: string;
  /** Import under this page; otherwise at the root of a section. */
  parent?: { id: string; title: string };
  allowShared: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [visibility, setVisibility] = useState<'private' | 'workspace'>('private');
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);

  const start = useMutation({
    mutationFn: () =>
      api.jobs.importMarkdown(workspaceId, files, { parentId: parent?.id, visibility }),
    onSuccess: (j) => setJobId(j.id),
    onError: (err) => toast.error(errorMessage(err)),
  });

  const status = job.data?.status;
  useEffect(() => {
    // Pages appear in the sidebar once the import is finished.
    if (status === 'done') void qc.invalidateQueries({ queryKey: keys.pages(workspaceId) });
  }, [status, qc, workspaceId]);
  const report = status === 'done' ? (job.data!.result as ImportReport) : null;

  const reset = (o: boolean) => {
    onOpenChange(o);
    if (!o) {
      setFiles([]);
      setJobId(null);
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    setFiles([...e.dataTransfer.files].filter((f) => /\.(md|markdown|zip)$/i.test(f.name)));
  };

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogContent
        title={t('importer.title')}
        description={jobId ? undefined : t('importer.hint')}
        className="max-w-lg"
      >
        {!jobId ? (
          <div className="space-y-4">
            <button
              type="button"
              onClick={() => input.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={cn(
                'flex w-full flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-8 text-sm text-muted-foreground hover:bg-muted',
                dragging && 'border-primary bg-accent',
              )}
            >
              <FileUp className="size-6" />
              {files.length ? t('importer.selected', { count: files.length }) : t('importer.drop')}
              {files.length > 0 && (
                <span className="max-w-full truncate text-xs">
                  {files.map((f) => f.name).join(', ')}
                </span>
              )}
            </button>
            <input
              ref={input}
              type="file"
              multiple
              accept={ACCEPT}
              className="hidden"
              data-testid="import-input"
              onChange={(e) => setFiles([...(e.target.files ?? [])])}
            />
            <div className="text-sm">
              <p className="mb-1 text-[13px] font-medium text-muted-foreground">
                {t('importer.destination')}
              </p>
              {parent ? (
                <p>{t('importer.into', { title: parent.title || t('common.untitled') })}</p>
              ) : (
                <div className="flex gap-4">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      checked={visibility === 'private'}
                      onChange={() => setVisibility('private')}
                    />
                    {t('sidebar.private')}
                  </label>
                  {allowShared && (
                    <label className="flex items-center gap-1.5">
                      <input
                        type="radio"
                        checked={visibility === 'workspace'}
                        onChange={() => setVisibility('workspace')}
                      />
                      {t('sidebar.shared')}
                    </label>
                  )}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => reset(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                onClick={() => start.mutate()}
                disabled={files.length === 0 || start.isPending}
              >
                {t('importer.start')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4" aria-live="polite">
            {(status === 'queued' || status === 'running' || !status) && (
              <>
                <p className="text-sm">
                  {status === 'running' ? t('importer.running') : t('importer.queued')}
                </p>
                <ProgressBar value={jobPercent(job.data)} label={t('importer.running')} />
              </>
            )}
            {status === 'failed' && (
              <p role="alert" className="text-sm text-destructive">
                {t('importer.failed')} : {job.data?.error}
              </p>
            )}
            {report && (
              <>
                <p className="text-sm font-medium" role="status">
                  {t('importer.done')} —{' '}
                  {t('importer.summary', {
                    pages: report.pagesCreated,
                    files: report.filesUploaded,
                  })}
                </p>
                <ul className="space-y-0.5">
                  {report.rootPages.slice(0, 10).map((p) => (
                    <li key={p.id}>
                      <Link
                        to={`/w/${workspaceId}/p/${p.id}`}
                        onClick={() => reset(false)}
                        className="text-sm text-primary underline-offset-4 hover:underline"
                      >
                        {t('importer.open')} « {p.title || t('common.untitled')} »
                      </Link>
                    </li>
                  ))}
                </ul>
                <ReportList
                  title={t('importer.errors', { count: report.errors.length })}
                  items={report.errors.map((e) => `${e.file} : ${e.message}`)}
                  tone="error"
                />
                <ReportList
                  title={t('importer.warnings', { count: report.warnings.length })}
                  items={report.warnings.map((w) => `${w.file} : ${w.message}`)}
                />
                <ReportList
                  title={t('importer.skipped', { count: report.skipped.length })}
                  items={report.skipped.map((s) => `${s.path} : ${s.reason}`)}
                />
              </>
            )}
            <div className="flex justify-end">
              <Button variant="secondary" onClick={() => reset(false)}>
                {t('common.close')}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ReportList({ title, items, tone }: { title: string; items: string[]; tone?: 'error' }) {
  if (items.length === 0) return null;
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className={cn('cursor-pointer font-medium', tone === 'error' && 'text-destructive')}>
        {title}
      </summary>
      <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs text-muted-foreground">
        {items.map((item, i) => (
          <li key={i} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </details>
  );
}
