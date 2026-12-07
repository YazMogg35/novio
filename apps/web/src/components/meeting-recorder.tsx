import { Mic, Pause, Play, Square, Trash2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { api, errorMessage } from '@/lib/api';
import {
  canCaptureSystemAudio,
  cancelRecording,
  discardRecording,
  loadPendingRecordings,
  pauseRecording,
  resumeRecording,
  startRecording,
  stopRecording,
  uploadRecording,
  useRecorder,
  type PendingRecording,
  type RecorderSource,
} from '@/lib/recorder';
import { cn } from '@/lib/utils';

const duration = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return `${h ? `${h}:` : ''}${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;
};

/** Dialog that starts a meeting recording. */
export function StartMeetingDialog({
  workspaceId,
  open,
  onOpenChange,
}: {
  workspaceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const system = canCaptureSystemAudio();
  const [source, setSource] = useState<RecorderSource>(system ? 'mic+system' : 'mic');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    const now = new Date();
    setTitle(
      t('meetings.defaultTitle', {
        date: new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(now),
        time: new Intl.DateTimeFormat(i18n.language, { timeStyle: 'short' }).format(now),
      }),
    );
  }, [open, t, i18n.language]);

  const start = async () => {
    setBusy(true);
    try {
      await startRecording({
        workspaceId,
        title: title.trim() || t('meetings.title'),
        source,
        messages: {
          noSystemAudio: t('meetings.noSystemAudio'),
          micDenied: t('meetings.micDenied'),
        },
      });
      onOpenChange(false);
    } catch (err) {
      // The user closed the screen-sharing picker: nothing to report.
      if (err instanceof DOMException && err.name === 'NotAllowedError') return;
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('meetings.start')} description={t('meetings.consent')}>
        <div className="space-y-4">
          <label className="block text-sm">
            <span className="mb-1 block text-muted-foreground">{t('meetings.pageTitle')}</span>
            <input
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm text-muted-foreground">{t('meetings.source')}</legend>
            {system && (
              <label className="flex items-start gap-2 rounded-md border p-2 text-sm">
                <input
                  type="radio"
                  name="meeting-source"
                  className="mt-1"
                  checked={source === 'mic+system'}
                  onChange={() => setSource('mic+system')}
                />
                <span>
                  <span className="font-medium">{t('meetings.sourceSystem')}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t('meetings.sourceSystemHint')}
                  </span>
                </span>
              </label>
            )}
            <label className="flex items-start gap-2 rounded-md border p-2 text-sm">
              <input
                type="radio"
                name="meeting-source"
                className="mt-1"
                checked={source === 'mic'}
                onChange={() => setSource('mic')}
              />
              <span>
                <span className="font-medium">{t('meetings.sourceMic')}</span>
                <span className="block text-xs text-muted-foreground">
                  {t('meetings.sourceMicHint')}
                </span>
              </span>
            </label>
          </fieldset>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button onClick={() => void start()} disabled={busy}>
              <Mic /> {t('meetings.record')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Floating bar while recording, and recordings waiting to be sent. */
export function MeetingRecorderBar() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { status, elapsed, current, pending } = useRecorder();

  useEffect(() => {
    void loadPendingRecordings();
  }, []);
  // Leaving the page while recording: ask for confirmation (the chunks are kept anyway).
  useEffect(() => {
    if (status !== 'recording' && status !== 'paused') return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [status]);

  const send = async (recording: PendingRecording) => {
    try {
      const pageId = await uploadRecording(recording, (title, audio, filename) =>
        api.meetings.create(recording.workspaceId, title, audio, filename),
      );
      toast.success(t('meetings.sent'));
      void navigate(`/w/${recording.workspaceId}/p/${pageId}`);
    } catch (err) {
      toast.error(t('meetings.sendFailed', { message: errorMessage(err) }));
    }
  };

  const stop = async () => {
    const recording = await stopRecording();
    if (recording) await send(recording);
  };

  if (status === 'idle' && pending.length === 0) return null;
  return (
    <div
      role="region"
      aria-label={t('meetings.title')}
      className="fixed left-1/2 top-2 z-50 flex max-w-[calc(100vw-1rem)] -translate-x-1/2 flex-col gap-1 print:hidden"
    >
      {(status === 'recording' || status === 'paused' || status === 'uploading') && (
        <div className="flex items-center gap-2 rounded-full border bg-background px-3 py-1.5 text-sm shadow-lg">
          <span
            className={cn(
              'size-2.5 rounded-full',
              status === 'recording' ? 'animate-pulse bg-red-500' : 'bg-muted-foreground',
            )}
            aria-hidden
          />
          <span className="max-w-48 truncate font-medium">
            {current?.title ?? t('meetings.title')}
          </span>
          <span className="tabular-nums text-muted-foreground" data-testid="meeting-elapsed">
            {status === 'uploading' ? t('meetings.sending') : duration(elapsed)}
          </span>
          {status === 'recording' && (
            <Button
              variant="ghost"
              size="icon"
              onClick={pauseRecording}
              aria-label={t('meetings.pause')}
              title={t('meetings.pause')}
            >
              <Pause />
            </Button>
          )}
          {status === 'paused' && (
            <Button
              variant="ghost"
              size="icon"
              onClick={resumeRecording}
              aria-label={t('meetings.resume')}
              title={t('meetings.resume')}
            >
              <Play />
            </Button>
          )}
          {status !== 'uploading' && (
            <>
              <Button size="sm" onClick={() => void stop()}>
                <Square /> {t('meetings.stop')}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('meetings.cancel')}
                title={t('meetings.cancel')}
                onClick={() =>
                  window.confirm(t('meetings.cancelConfirm')) && void cancelRecording()
                }
              >
                <Trash2 />
              </Button>
            </>
          )}
        </div>
      )}
      {status === 'idle' &&
        pending.map((p) => (
          <div
            key={p.id}
            className="flex items-center gap-2 rounded-lg border bg-background px-3 py-1.5 text-sm shadow-lg"
          >
            <span className="min-w-0 flex-1 truncate">
              {t('meetings.pending', { title: p.title })}
            </span>
            <Button size="sm" onClick={() => void send(p)}>
              <Upload /> {t('meetings.send')}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('meetings.discard')}
              onClick={() =>
                window.confirm(t('meetings.discardConfirm')) && void discardRecording(p.id)
              }
            >
              <Trash2 />
            </Button>
          </div>
        ))}
    </div>
  );
}
