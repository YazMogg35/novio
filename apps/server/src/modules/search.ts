import { sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { searchQuery, searchResultSchema, workspaceParams } from '@novio/shared';
import type { AppContext } from '../context';
import { requireAuth } from '../plugins/auth';
import { getMemberRole } from './workspaces/service';

/** Turns free text into a prefix tsquery: "réun lanc" → "réun:* & lanc:*". */
export function toPrefixTsQuery(input: string): string | null {
  const terms = input
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.slice(0, 8);
  if (!terms?.length) return null;
  return terms.map((t) => `${t}:*`).join(' & ');
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/**
 * Builds an excerpt of `text` around the first word starting with one of the query terms
 * (accent- and case-insensitive) and wraps matching words in «« »». Returns '' when nothing matches.
 */
export function highlightSnippet(text: string, query: string, maxWords = 20): string {
  const terms = (fold(query).match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8);
  if (!terms.length || !text) return '';
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const isMatch = (w: string) => {
    const folded = fold(w).replace(/^[^\p{L}\p{N}]+/u, '');
    return terms.some((t) => folded.startsWith(t));
  };
  const first = words.findIndex(isMatch);
  if (first === -1) return '';
  const start = Math.max(0, first - 4);
  const slice = words.slice(start, start + maxWords).map((w) => {
    if (!isMatch(w)) return w;
    const [, lead = '', core = '', trail = ''] =
      /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u.exec(w) ?? [];
    return `${lead}««${core}»»${trail}`;
  });
  return `${start > 0 ? '… ' : ''}${slice.join(' ')}${start + maxWords < words.length ? ' …' : ''}`;
}

export function searchRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);

    app.get(
      '/workspaces/:workspaceId/search',
      {
        schema: {
          tags: ['pages'],
          summary: 'Recherche plein texte (titres et contenu, insensible aux accents)',
          params: workspaceParams,
          querystring: searchQuery,
          response: { 200: z.array(searchResultSchema) },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { workspaceId } = req.params;
        await getMemberRole(ctx.db, workspaceId, userId);
        const tsq = toPrefixTsQuery(req.query.q);
        if (!tsq) return [];
        const like = `%${req.query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        const res = await ctx.db.execute<{
          id: string;
          parent_id: string | null;
          title: string;
          icon: string | null;
          updated_at: Date;
          content: string | null;
        }>(sql`
          WITH q AS (SELECT to_tsquery('french', immutable_unaccent(${tsq})) AS query),
          hits AS (
            SELECT p.id, p.parent_id, p.title, p.icon, p.updated_at,
                   ts_rank(p.search_vector, q.query) AS rank
            FROM pages p CROSS JOIN q
            WHERE p.workspace_id = ${workspaceId}
              AND p.deleted_at IS NULL
              AND page_access(p.id, ${userId}) IS NOT NULL
              AND (p.search_vector @@ q.query
                   OR immutable_unaccent(p.title) ILIKE immutable_unaccent(${like}))
            ORDER BY rank DESC, p.updated_at DESC
            LIMIT ${req.query.limit}
          )
          SELECT h.*, left(c.content_text, 20000) AS content
          FROM hits h LEFT JOIN page_contents c ON c.page_id = h.id
          ORDER BY h.rank DESC, h.updated_at DESC`);
        return res.rows.map((r) => ({
          id: r.id,
          parentId: r.parent_id,
          title: r.title,
          icon: r.icon,
          updatedAt: new Date(r.updated_at).toISOString(),
          snippet: highlightSnippet(r.content ?? '', req.query.q),
        }));
      },
    );
  };
}
