import { and, eq, isNull, sql } from 'drizzle-orm';
import { pageChunks, pageContents, pages } from '@novio/db';
import type { AppContext } from '../context';
import { sha256 } from '../lib/crypto';
import { recordUsage, resolveFeature, type ResolvedFeature } from './settings';

const CHUNK_CHARS = 1200;
const EMBED_BATCH = 64;
export const TOP_K = 8;

/** Splits page text into overlapping chunks of ~1200 characters, on line boundaries when possible. */
export function chunkText(title: string, text: string): string[] {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return title.trim() ? [`# ${title}`] : [];
  const pieces: string[] = [];
  for (const line of lines) {
    if (line.length <= CHUNK_CHARS) pieces.push(line);
    else
      for (let i = 0; i < line.length; i += CHUNK_CHARS)
        pieces.push(line.slice(i, i + CHUNK_CHARS));
  }
  const chunks: string[] = [];
  let current: string[] = [];
  let size = 0;
  for (const piece of pieces) {
    if (size + piece.length > CHUNK_CHARS && current.length) {
      chunks.push(current.join('\n'));
      // Overlap: repeat the last line so a sentence split across chunks stays findable.
      const last = current[current.length - 1]!;
      current = last.length < CHUNK_CHARS / 3 ? [last] : [];
      size = current.reduce((n, l) => n + l.length, 0);
    }
    current.push(piece);
    size += piece.length;
  }
  if (current.length) chunks.push(current.join('\n'));
  // The title helps both retrieval and the citation.
  return chunks.map((c) => `# ${title || 'Sans titre'}\n${c}`);
}

/**
 * (Re)builds the embeddings of one page. Unchanged chunks keep their vector (no new API call).
 * Returns the number of chunks embedded, or null when semantic search is not configured.
 */
export async function indexPage(
  ctx: AppContext,
  pageId: string,
  feature?: ResolvedFeature | null,
): Promise<number | null> {
  const embed = feature === undefined ? await resolveFeature(ctx, 'embed') : feature;
  if (!embed) return null;
  const model = embed.config.model;
  const [page] = await ctx.db
    .select({
      id: pages.id,
      workspaceId: pages.workspaceId,
      title: pages.title,
      text: pageContents.contentText,
    })
    .from(pages)
    .leftJoin(pageContents, eq(pageContents.pageId, pages.id))
    .where(and(eq(pages.id, pageId), isNull(pages.deletedAt)));
  if (!page) {
    await ctx.db.delete(pageChunks).where(eq(pageChunks.pageId, pageId));
    return 0;
  }
  const texts = chunkText(page.title, page.text ?? '');
  const existing = await ctx.db
    .select({ hash: pageChunks.contentHash, embedding: pageChunks.embedding })
    .from(pageChunks)
    .where(and(eq(pageChunks.pageId, pageId), eq(pageChunks.model, model)));
  const known = new Map(existing.map((e) => [e.hash, e.embedding]));

  const hashes = texts.map((t) => sha256(`${model}\n${t}`));
  const missing = texts.map((t, i) => ({ text: t, i })).filter(({ i }) => !known.has(hashes[i]!));
  let inputTokens = 0;
  for (let start = 0; start < missing.length; start += EMBED_BATCH) {
    const batch = missing.slice(start, start + EMBED_BATCH);
    const { vectors, inputTokens: used } = await embed.provider.embed(
      batch.map((b) => b.text),
      model,
    );
    inputTokens += used;
    batch.forEach((b, k) => known.set(hashes[b.i]!, vectors[k]!));
  }
  await ctx.db.transaction(async (tx) => {
    await tx.delete(pageChunks).where(eq(pageChunks.pageId, pageId));
    if (texts.length) {
      await tx.insert(pageChunks).values(
        texts.map((text, i) => ({
          pageId,
          workspaceId: page.workspaceId,
          chunkIndex: i,
          text,
          contentHash: hashes[i]!,
          model,
          embedding: known.get(hashes[i]!)!,
        })),
      );
    }
  });
  if (missing.length) {
    await recordUsage(ctx, {
      userId: null,
      workspaceId: page.workspaceId,
      feature: 'embed',
      config: embed.config,
      inputTokens,
      outputTokens: 0,
    });
  }
  return missing.length;
}

/** Pages whose index is missing, stale (content changed) or built with another model. */
export async function pagesToIndex(ctx: AppContext, model: string, limit = 500): Promise<string[]> {
  const res = await ctx.db.execute<{ id: string }>(sql`
    SELECT p.id FROM pages p
    LEFT JOIN page_contents c ON c.page_id = p.id
    WHERE p.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM page_chunks k
        WHERE k.page_id = p.id AND k.model = ${model}
          AND k.indexed_at >= greatest(p.updated_at, coalesce(c.updated_at, p.updated_at))
      )
    ORDER BY p.updated_at DESC
    LIMIT ${limit}`);
  return res.rows.map((r) => r.id);
}

export interface RetrievedChunk {
  pageId: string;
  title: string;
  icon: string | null;
  text: string;
  distance: number;
}

/** Nearest chunks among the pages the user can read (cosine distance, exact search). */
export async function retrieve(
  ctx: AppContext,
  workspaceId: string,
  userId: string,
  vector: number[],
  model: string,
): Promise<RetrievedChunk[]> {
  const literal = `[${vector.join(',')}]`;
  const res = await ctx.db.execute<{
    page_id: string;
    title: string;
    icon: string | null;
    text: string;
    distance: number;
  }>(sql`
    SELECT k.page_id, p.title, p.icon, k.text, k.embedding <=> ${literal}::vector AS distance
    FROM page_chunks k
    JOIN pages p ON p.id = k.page_id
    WHERE k.workspace_id = ${workspaceId}
      AND k.model = ${model}
      AND vector_dims(k.embedding) = ${vector.length}
      AND p.deleted_at IS NULL
      AND page_access(p.id, ${userId}) IS NOT NULL
    ORDER BY distance
    LIMIT ${TOP_K}`);
  return res.rows.map((r) => ({
    pageId: r.page_id,
    title: r.title,
    icon: r.icon,
    text: r.text,
    distance: Number(r.distance),
  }));
}
