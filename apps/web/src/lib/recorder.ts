// Meeting recorder: microphone, plus the computer's sound (the video call) through screen sharing
// on desktop browsers. Audio only. Chunks are kept in IndexedDB while recording, so a closed tab
// or a failed upload never loses the meeting.
import { useSyncExternalStore } from 'react';

export type RecorderSource = 'mic' | 'mic+system';
export type RecorderStatus = 'idle' | 'recording' | 'paused' | 'uploading';

export interface PendingRecording {
  id: string;
  workspaceId: string;
  title: string;
  mimeType: string;
  startedAt: number;
}

interface RecorderState {
  status: RecorderStatus;
  current: PendingRecording | null;
  /** Milliseconds recorded (pauses excluded). */
  elapsed: number;
  /** Recordings that were not sent (tab closed, upload failed). */
  pending: PendingRecording[];
  error: string | null;
}

let state: RecorderState = { status: 'idle', current: null, elapsed: 0, pending: [], error: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<RecorderState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

export function useRecorder(): RecorderState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => state,
    () => state,
  );
}

// --- IndexedDB ------------------------------------------------------------------------------

export const RECORDINGS_DB = 'novio-recordings';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(RECORDINGS_DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('meta', { keyPath: 'id' });
      req.result
        .createObjectStore('chunks', { autoIncrement: true })
        .createIndex('recording', 'recording');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(
  stores: string[],
  mode: IDBTransactionMode,
  fn: (t: IDBTransaction) => IDBRequest<T> | void,
) {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => {
      db.close();
      resolve(req ? req.result : (undefined as T));
    };
    t.onerror = () => reject(t.error);
  });
}

const saveMeta = (meta: PendingRecording) =>
  tx(['meta'], 'readwrite', (t) => void t.objectStore('meta').put(meta));
const saveChunk = (recording: string, data: Blob) =>
  tx(['chunks'], 'readwrite', (t) => void t.objectStore('chunks').add({ recording, data }));
const listMeta = () =>
  tx<PendingRecording[]>(['meta'], 'readonly', (t) => t.objectStore('meta').getAll());
const chunksOf = (recording: string) =>
  tx<{ recording: string; data: Blob }[]>(['chunks'], 'readonly', (t) =>
    t.objectStore('chunks').index('recording').getAll(recording),
  );
async function deleteRecording(id: string) {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction(['meta', 'chunks'], 'readwrite');
    t.objectStore('meta').delete(id);
    const index = t.objectStore('chunks').index('recording');
    const cursor = index.openKeyCursor(IDBKeyRange.only(id));
    cursor.onsuccess = () => {
      if (cursor.result) {
        t.objectStore('chunks').delete(cursor.result.primaryKey);
        cursor.result.continue();
      }
    };
    t.oncomplete = () => {
      db.close();
      resolve();
    };
    t.onerror = () => reject(t.error);
  });
}

// --- Recording ------------------------------------------------------------------------------

let media: {
  recorder: MediaRecorder;
  streams: MediaStream[];
  context: AudioContext;
  wakeLock: WakeLockSentinel | null;
} | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let resumedAt = 0;

export const canCaptureSystemAudio = () =>
  typeof navigator !== 'undefined' &&
  Boolean(navigator.mediaDevices && 'getDisplayMedia' in navigator.mediaDevices) &&
  !/Android|iPhone|iPad/i.test(navigator.userAgent);

const pickMime = () =>
  ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(
    (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m),
  ) ?? '';

export const extensionFor = (mime: string) =>
  mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';

function tick() {
  if (state.status === 'recording') set({ elapsed: state.elapsed + (Date.now() - resumedAt) });
  resumedAt = Date.now();
}

/** Starts recording; errors are thrown with a message for the user. */
export async function startRecording(opts: {
  workspaceId: string;
  title: string;
  source: RecorderSource;
  messages: { noSystemAudio: string; micDenied: string };
}) {
  if (state.status !== 'idle') return;
  const streams: MediaStream[] = [];
  try {
    if (opts.source === 'mic+system') {
      // Chrome / Edge: the user picks a screen, window or tab and ticks "share audio".
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      // Only the sound is kept.
      display.getVideoTracks().forEach((t) => (t.enabled = false));
      if (display.getAudioTracks().length === 0) {
        display.getTracks().forEach((t) => t.stop());
        throw new Error(opts.messages.noSystemAudio);
      }
      streams.push(display);
    }
    try {
      streams.push(
        await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        }),
      );
    } catch {
      throw new Error(opts.messages.micDenied);
    }
  } catch (err) {
    streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    throw err;
  }

  // Both sources mixed into one mono track. Summed as is, a voice on the microphone over the
  // meeting sound clips (distortion that hurts the transcription): each source is lowered and the
  // mix goes through a limiter.
  const context = new AudioContext();
  const destination = context.createMediaStreamDestination();
  destination.channelCount = 1;
  destination.channelCountMode = 'explicit';
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 6;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.25;
  limiter.connect(destination);
  const sources = streams.filter((s) => s.getAudioTracks().length);
  for (const s of sources) {
    const gain = context.createGain();
    gain.gain.value = sources.length > 1 ? 0.7 : 1;
    context.createMediaStreamSource(s).connect(gain).connect(limiter);
  }
  const mimeType = pickMime();
  const recorder = new MediaRecorder(destination.stream, {
    ...(mimeType ? { mimeType } : {}),
    audioBitsPerSecond: 48_000,
  });
  const current: PendingRecording = {
    id: crypto.randomUUID(),
    workspaceId: opts.workspaceId,
    title: opts.title,
    mimeType: recorder.mimeType || mimeType || 'audio/webm',
    startedAt: Date.now(),
  };
  await saveMeta(current);
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) void saveChunk(current.id, e.data);
  };
  media = { recorder, streams, context, wakeLock: null };
  const session = media;
  // Keeps the screen on (phones stop recording when locked). Never blocks the start.
  navigator.wakeLock?.request('screen').then(
    (lock) => (media === session ? (session.wakeLock = lock) : void lock.release()),
    () => {},
  );
  recorder.start(5000);
  resumedAt = Date.now();
  set({ status: 'recording', current, elapsed: 0, error: null });
  timer = setInterval(tick, 500);
}

export function pauseRecording() {
  if (state.status !== 'recording' || !media) return;
  tick();
  media.recorder.pause();
  set({ status: 'paused' });
}

export function resumeRecording() {
  if (state.status !== 'paused' || !media) return;
  media.recorder.resume();
  resumedAt = Date.now();
  set({ status: 'recording' });
}

async function release() {
  clearInterval(timer);
  if (!media) return;
  const { recorder, streams, context, wakeLock } = media;
  media = null;
  if (recorder.state !== 'inactive') {
    await new Promise<void>((resolve) => {
      recorder.addEventListener('stop', () => resolve(), { once: true });
      recorder.stop();
    });
  }
  streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
  await context.close().catch(() => {});
  await wakeLock?.release().catch(() => {});
  // Let the last chunk reach IndexedDB.
  await new Promise((r) => setTimeout(r, 300));
}

/** Stops the recording and returns it (still stored until `discard`). */
export async function stopRecording(): Promise<PendingRecording | null> {
  const current = state.current;
  tick();
  await release();
  set({ status: 'idle', current: null });
  return current;
}

export async function cancelRecording() {
  const current = state.current;
  await release();
  if (current) await deleteRecording(current.id).catch(() => {});
  set({ status: 'idle', current: null, elapsed: 0 });
}

/** Sends a stored recording; returns the meeting page id. */
export async function uploadRecording(
  recording: PendingRecording,
  send: (title: string, audio: Blob, filename: string) => Promise<{ pageId: string }>,
): Promise<string> {
  set({ status: 'uploading', error: null });
  try {
    const chunks = await chunksOf(recording.id);
    if (chunks.length === 0) throw new Error('empty');
    const blob = new Blob(
      chunks.map((c) => c.data),
      { type: recording.mimeType },
    );
    const { pageId } = await send(
      recording.title,
      blob,
      `reunion.${extensionFor(recording.mimeType)}`,
    );
    await deleteRecording(recording.id);
    set({ status: 'idle', pending: state.pending.filter((p) => p.id !== recording.id) });
    return pageId;
  } catch (err) {
    set({
      status: 'idle',
      pending: [...state.pending.filter((p) => p.id !== recording.id), recording],
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export async function discardRecording(id: string) {
  await deleteRecording(id).catch(() => {});
  set({ pending: state.pending.filter((p) => p.id !== id) });
}

/** Recordings left from a previous session (tab closed during a meeting, failed upload). */
export async function loadPendingRecordings() {
  try {
    const list = await listMeta();
    set({ pending: list.filter((r) => r.id !== state.current?.id) });
  } catch {
    /* IndexedDB unavailable */
  }
}
