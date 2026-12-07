import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { files } from '@novio/db';
import { v7 as uuidv7 } from 'uuid';
import type { AppContext } from '../context';

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  weba: 'audio/webm',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export const mimeFromName = (name: string) =>
  MIME[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
export const isImageMime = (mime: string) =>
  /^image\/(png|jpe?g|gif|webp|avif|svg\+xml|bmp)$/.test(mime);

/** Stores an in-memory file (import, export…) and registers it in `files`. */
export async function storeBuffer(
  ctx: AppContext,
  input: {
    workspaceId: string;
    pageId: string | null;
    uploaderId: string;
    filename: string;
    data: Uint8Array;
  },
) {
  const id = uuidv7();
  const key = `${input.workspaceId}/${id}`;
  const mime = mimeFromName(input.filename);
  const buffer = Buffer.from(input.data);
  await ctx.storage.put(key, Readable.from(buffer), mime);
  const [row] = await ctx.db
    .insert(files)
    .values({
      id,
      workspaceId: input.workspaceId,
      pageId: input.pageId,
      uploaderId: input.uploaderId,
      storage: ctx.storage.driver,
      storageKey: key,
      filename: input.filename.slice(0, 255),
      mime,
      size: buffer.length,
      sha256: createHash('sha256').update(buffer).digest('hex'),
    })
    .returning();
  return row!;
}

export async function readStored(ctx: AppContext, key: string): Promise<Buffer> {
  const stream = await ctx.storage.get(key);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
}
