import { execFileSync } from 'node:child_process';
import { eq } from 'drizzle-orm';
import ffmpegPath from 'ffmpeg-static';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { aiUsage, pageContents } from '@novio/db';
import {
  PAGE_FRAGMENT,
  type Job,
  type MeetingCreated,
  type Page,
  type PageSummary,
} from '@novio/shared';
import { prepareAudio } from '../src/ai/audio';
import { splitTopic, transcriptParagraphs } from '../src/ai/meeting';
import { MEETING_JOB } from '../src/lib/jobs';
import { processJob } from '../src/worker/index';
import { startOpenAIMock, type MockServer } from './ai-mocks';
import { bearer, registerUser, setupTestApp, type TestUser } from './helpers';

const env = setupTestApp();
let openai: MockServer;
beforeAll(async () => {
  openai = await startOpenAIMock(() => [
    '# Devis client\n\n## Résumé\n\nPoint d’avancement.\n\n## Tâches\n\n- [ ] Marie : devis pour vendredi',
  ]);
});
afterAll(() => openai.close());

/** A short tone recorded as WebM/Opus, like the browser does. */
const recording = (seconds = 3) =>
  execFileSync(ffmpegPath as unknown as string, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${seconds}`,
    '-c:a',
    'libopus',
    '-f',
    'webm',
    'pipe:1',
  ]);

function multipart(title: string, audio: Buffer, filename = 'reunion.webm') {
  const boundary = '----novio-meeting';
  return {
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="title"\r\n\r\n${title}\r\n`,
      ),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="${filename}"\r\nContent-Type: audio/webm\r\n\r\n`,
      ),
      audio,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

async function configure(admin: TestUser, transcribeModel: string, withChat = true) {
  const provider = (
    await env.app.inject({
      method: 'POST',
      url: '/api/admin/ai/providers',
      headers: bearer(admin),
      payload: { name: 'Local', kind: 'openai', baseUrl: `${openai.url}/v1` },
    })
  ).json<{ id: string }>();
  const res = await env.app.inject({
    method: 'PUT',
    url: '/api/admin/ai',
    headers: bearer(admin),
    payload: {
      enabled: true,
      monthlyTokenLimit: 0,
      features: {
        write: null,
        embed: null,
        chat: withChat ? { providerId: provider.id, model: 'chat' } : null,
        transcribe: { providerId: provider.id, model: transcribeModel },
      },
    },
  });
  expect(res.statusCode).toBe(200);
}

const upload = (user: TestUser, audio: Buffer, title = 'Réunion du 2 déc. 2026 à 14:05') => {
  const { payload, headers } = multipart(title, audio);
  return env.app.inject({
    method: 'POST',
    url: `/api/workspaces/${user.workspaceId}/meetings`,
    payload,
    headers: { ...headers, ...bearer(user) },
  });
};

const xmlOf = async (pageId: string) => {
  const [row] = await env.ctx.db.select().from(pageContents).where(eq(pageContents.pageId, pageId));
  const doc = new Y.Doc();
  if (row?.ydoc) Y.applyUpdate(doc, new Uint8Array(row.ydoc));
  return doc.getXmlFragment(PAGE_FRAGMENT).toString();
};

describe('audio helpers', () => {
  it('re-encodes and cuts recordings, groups transcript lines by minute', async () => {
    const chunks = await prepareAudio(recording(2));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.data.length).toBeGreaterThan(100);
    await expect(prepareAudio(Buffer.from('pas du son'))).rejects.toThrow();
    expect(
      transcriptParagraphs(
        [
          { start: 0, end: 5, text: 'Un.' },
          { start: 30, end: 35, text: 'Deux.' },
          { start: 75, end: 80, text: 'Trois.' },
          { start: 3700, end: 3705, text: 'Quatre.' },
        ],
        '',
      ),
    ).toEqual(['[00:00] Un. Deux.', '[01:15] Trois.', '[1:01:40] Quatre.']);
    expect(splitTopic('# Budget 2027\n\n## Résumé\n\nok')).toEqual({
      topic: 'Budget 2027',
      body: '## Résumé\n\nok',
    });
  });
});

describe('meetings', () => {
  it('is unavailable until transcription is configured', async () => {
    const user = await registerUser(env);
    expect((await upload(user, recording(1))).statusCode).toBe(404);
  });

  it('transcribes, summarizes and fills the meeting page', async () => {
    const user = await registerUser(env);
    await configure(user, 'whisper-1');
    const status = (
      await env.app.inject({ method: 'GET', url: '/api/ai/status', headers: bearer(user) })
    ).json<{ transcribe: boolean }>();
    expect(status.transcribe).toBe(true);

    const res = await upload(user, recording(3));
    expect(res.statusCode).toBe(201);
    const { pageId, jobId } = res.json<MeetingCreated>();
    const tree = (
      await env.app.inject({
        method: 'GET',
        url: `/api/workspaces/${user.workspaceId}/pages`,
        headers: bearer(user),
      })
    ).json<PageSummary[]>();
    const page = tree.find((p) => p.id === pageId)!;
    expect(tree.find((p) => p.id === page.parentId)).toMatchObject({
      kind: 'folder',
      title: 'Réunions',
    });
    expect(await xmlOf(pageId)).toContain('Transcription en cours');

    await processJob(MEETING_JOB, { jobId }, env.ctx);
    const job = (
      await env.app.inject({ method: 'GET', url: `/api/jobs/${jobId}`, headers: bearer(user) })
    ).json<Job>();
    expect(job).toMatchObject({ status: 'done', type: 'meeting' });
    const xml = await xmlOf(pageId);
    expect(xml).toContain('Résumé');
    expect(xml).toContain('Marie : devis pour vendredi');
    expect(xml).toContain('[00:00] Bonjour à tous. Marie prépare le devis pour vendredi.');
    expect(xml).toContain(`/api/files/`); // the recording stays in the page
    expect(xml).not.toContain('Transcription en cours');
    const updated = (
      await env.app.inject({ method: 'GET', url: `/api/pages/${pageId}`, headers: bearer(user) })
    ).json<Page>();
    expect(updated.title).toBe('Réunion du 2 déc. 2026 à 14:05 — Devis client');

    const transcription = openai.requests
      .filter((r) => r.path.endsWith('/audio/transcriptions'))
      .at(-1)!;
    expect(transcription.body).toMatchObject({
      model: 'whisper-1',
      response_format: 'verbose_json',
    });
    const usage = await env.ctx.db.select().from(aiUsage).where(eq(aiUsage.feature, 'transcribe'));
    expect(Number(usage.at(-1)!.costEstimate)).toBeCloseTo((0.006 * 2.5) / 60, 6);
  });

  it('keeps the recording and reports the error when transcription fails', async () => {
    const user = await registerUser(env);
    await configure(user, 'broken', false);
    const { pageId, jobId } = (await upload(user, recording(1))).json<MeetingCreated>();
    await processJob(MEETING_JOB, { jobId }, env.ctx);
    const job = (
      await env.app.inject({ method: 'GET', url: `/api/jobs/${jobId}`, headers: bearer(user) })
    ).json<Job>();
    expect(job.status).toBe('failed');
    const xml = await xmlOf(pageId);
    expect(xml).toContain('La transcription a échoué');
    expect(xml).toContain('/api/files/');
  });

  it('refuses other formats', async () => {
    const user = await registerUser(env);
    await configure(user, 'whisper-1');
    const { payload, headers } = multipart('x', Buffer.from('abc'), 'notes.txt');
    const res = await env.app.inject({
      method: 'POST',
      url: `/api/workspaces/${user.workspaceId}/meetings`,
      payload,
      headers: { ...headers, ...bearer(user) },
    });
    expect(res.statusCode).toBe(400);
  });
});
