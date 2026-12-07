import { Component, type ReactNode } from 'react';
import i18n from '@/i18n';
import { Button } from './ui/button';

const RELOAD_KEY = 'novio-chunk-reload';

/** A file of the previous version was requested after a deployment: reload once on the new one. */
export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /dynamically imported module|Importing a module script failed|ChunkLoadError|module script|preload CSS/i.test(
    message,
  );
}

export function reloadForNewVersion(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 10_000) return false; // already tried: show the error instead of looping
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    /* storage unavailable */
  }
  location.reload();
  return true;
}

/** Replaces a blank screen by a message and a reload button when rendering fails. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  override state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  override componentDidCatch(error: unknown) {
    console.error(error);
    if (isChunkLoadError(error)) reloadForNewVersion();
  }

  override render() {
    if (this.state.error === null) return this.props.children;
    return (
      <div role="alert" className="flex min-h-dvh flex-col items-center justify-center gap-3 p-6">
        <p className="text-base font-semibold">{i18n.t('common.crashTitle')}</p>
        <p className="max-w-sm text-center text-sm text-muted-foreground">
          {i18n.t('common.crashHint')}
        </p>
        <Button onClick={() => location.reload()}>{i18n.t('common.reload')}</Button>
      </div>
    );
  }
}
