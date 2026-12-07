// Audio preparation for transcription: mono 16 kHz Opus, cut into chunks (APIs limit the upload
// size, ~25 MB for OpenAI). Uses the ffmpeg binary shipped by the ffmpeg-static package.
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';

const run = promisify(execFile);

/** Length of a chunk in seconds (10 min of 32 kbit/s Opus ≈ 2.4 MB). */
export const CHUNK_SECONDS = 600;

export interface AudioChunk {
  /** Offset of the chunk in the recording, in seconds. */
  offset: number;
  data: Uint8Array;
}

/** Re-encodes the recording and cuts it into chunks of CHUNK_SECONDS. */
export async function prepareAudio(input: Uint8Array): Promise<AudioChunk[]> {
  if (!ffmpegPath) throw new Error('ffmpeg introuvable');
  const dir = await mkdtemp(join(tmpdir(), 'novio-audio-'));
  try {
    await writeFile(join(dir, 'input'), input);
    await run(
      ffmpegPath as unknown as string,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        join(dir, 'input'),
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'libopus',
        '-b:a',
        '32k',
        '-f',
        'segment',
        '-segment_time',
        String(CHUNK_SECONDS),
        '-reset_timestamps',
        '1',
        join(dir, 'chunk-%03d.ogg'),
      ],
      { maxBuffer: 16 * 1024 * 1024, timeout: 30 * 60_000 },
    );
    const names = (await readdir(dir)).filter((n) => n.startsWith('chunk-')).sort();
    if (names.length === 0) throw new Error('Enregistrement vide ou illisible');
    return Promise.all(
      names.map(async (name, i) => ({
        offset: i * CHUNK_SECONDS,
        data: new Uint8Array(await readFile(join(dir, name))),
      })),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** One second of silence (Opus), to test a transcription service. */
export async function silence(seconds = 1): Promise<Uint8Array> {
  if (!ffmpegPath) throw new Error('ffmpeg introuvable');
  const dir = await mkdtemp(join(tmpdir(), 'novio-audio-'));
  try {
    const out = join(dir, 'silence.ogg');
    await run(ffmpegPath as unknown as string, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `anullsrc=r=16000:cl=mono`,
      '-t',
      String(seconds),
      '-c:a',
      'libopus',
      '-b:a',
      '24k',
      out,
    ]);
    return new Uint8Array(await readFile(out));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
