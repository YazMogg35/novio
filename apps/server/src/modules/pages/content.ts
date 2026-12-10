// Page content as Markdown: read a page, append to it (used by the MCP connector and scripts).
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import * as Y from 'yjs';
import { pageContents } from '@novio/db';
import {
  appendMarkdownBody,
  errorResponse,
  idParams,
  PAGE_FRAGMENT,
  pageMarkdownSchema,
  WHITEBOARD_ELEMENTS,
  whiteboardText,
  type WhiteboardElementLike,
} from '@novio/shared';
import { extractContent } from '../../collab/extract';
import type { AppContext } from '../../context';
import { AppError, badRequest } from '../../lib/errors';
import { flushPages, publishWorkspaceEvent, requestCollab } from '../../lib/events';
import { noContent } from '../../lib/schemas';
import { exportBlocks } from '../../markdown/export-job';
import { getConverter } from '../../markdown/schema';
import { requireAuth } from '../../plugins/auth';
import { saveProjections } from './projections';
import { loadPage } from './service';

type Block = Parameters<typeof exportBlocks>[0][number];

/** Markdown of a stored Yjs document; links to other pages become `novio:page/<id>`. */
export async function documentMarkdown(ydoc: Buffer | null | undefined): Promise<string> {
  if (!ydoc) return '';
  const converter = getConverter();
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, new Uint8Array(ydoc));
    const blocks = converter.yDocToBlocks(doc, PAGE_FRAGMENT) as unknown as Block[];
    const exported = exportBlocks(blocks, {
      pageLink: (id) => `novio:page/${id}`,
      fileLink: () => null,
    });
    const markdown = (await converter.blocksToMarkdownLossy(exported as never)).trim();
    // Whiteboard: its texts (shapes, labels), top to bottom.
    const texts = whiteboardText(
      doc.getMap<WhiteboardElementLike>(WHITEBOARD_ELEMENTS).values(),
    ).map((text) => `- ${text.replace(/\s*\n\s*/g, ' ')}`);
    return [markdown, texts.join('\n')].filter(Boolean).join('\n\n');
  } finally {
    doc.destroy();
  }
}

export function pageContentRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);
    const tags = ['pages'];

    app.get(
      '/:id/markdown',
      {
        schema: {
          tags,
          summary: 'Contenu d’une page en Markdown',
          params: idParams,
          response: { 200: pageMarkdownSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const { page } = await loadPage(ctx.db, req.params.id, userId);
        // What was typed in the last seconds is included.
        await flushPages(ctx.redis, [page.id]);
        const [content] = await ctx.db
          .select({ ydoc: pageContents.ydoc })
          .from(pageContents)
          .where(eq(pageContents.pageId, page.id));
        return {
          id: page.id,
          title: page.title,
          kind: page.kind,
          markdown: await documentMarkdown(content?.ydoc),
          updatedAt: page.updatedAt.toISOString(),
        };
      },
    );

    app.post(
      '/:id/append',
      {
        schema: {
          tags,
          summary: 'Ajouter du Markdown à la fin d’une page',
          description:
            'Les blocs sont ajoutés au document vivant : les éditeurs ouverts les reçoivent aussitôt.',
          params: idParams,
          body: appendMarkdownBody,
          response: { 204: noContent, 400: errorResponse, 404: errorResponse, 423: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { page } = await loadPage(ctx.db, req.params.id, userId, { edit: true });
        if (page.locked) throw new AppError(423, 'PAGE_LOCKED', 'Cette page est verrouillée');
        if (page.kind !== 'page' && page.kind !== 'db_row')
          throw badRequest('Ce type de page n’a pas de contenu', 'NO_DOCUMENT');
        const blocks = await getConverter().tryParseMarkdownToBlocks(req.body.markdown);
        const addition = getConverter().blocksToYDoc(blocks as never, PAGE_FRAGMENT);
        try {
          const update = Buffer.from(Y.encodeStateAsUpdate(addition));
          const result = await requestCollab(ctx.redis, (replyKey) => ({
            type: 'append',
            pageIds: [page.id],
            update: update.toString('base64'),
            userId,
            replyKey,
          }));
          if (result === null) {
            // No collaboration server running: append to the stored document directly.
            const [content] = await ctx.db
              .select({ ydoc: pageContents.ydoc })
              .from(pageContents)
              .where(eq(pageContents.pageId, page.id));
            const doc = new Y.Doc();
            try {
              if (content?.ydoc) Y.applyUpdate(doc, new Uint8Array(content.ydoc));
              appendFragment(doc, addition);
              await saveProjections(
                ctx.db,
                page,
                extractContent(doc.getXmlFragment(PAGE_FRAGMENT)),
                Buffer.from(Y.encodeStateAsUpdate(doc)),
              );
            } finally {
              doc.destroy();
            }
            await publishWorkspaceEvent(ctx.redis, page.workspaceId, {
              type: 'pages-changed',
              pageIds: [page.id],
            });
          } else if (result !== 'ok') {
            throw new AppError(503, 'COLLAB_UNAVAILABLE', 'Ajout impossible pour le moment');
          }
        } finally {
          addition.destroy();
        }
        reply.code(204).send(null);
      },
    );
  };
}

/**
 * Appends the blocks of `source` at the end of the page document `target`. A BlockNote document
 * holds a single root "blockGroup": the new blocks go inside it (a second group would be ignored).
 */
export function appendFragment(target: Y.Doc, source: Y.Doc) {
  const live = target.getXmlFragment(PAGE_FRAGMENT);
  const added = source.getXmlFragment(PAGE_FRAGMENT);
  const liveGroup = live.get(0);
  const addedGroup = added.get(0);
  const isGroup = (node: unknown): node is Y.XmlElement =>
    node instanceof Y.XmlElement && node.nodeName === 'blockGroup';
  const clones = (nodes: (Y.XmlElement | Y.XmlText)[]) => nodes.map((node) => node.clone());
  if (isGroup(liveGroup) && isGroup(addedGroup)) {
    liveGroup.insert(
      liveGroup.length,
      clones(addedGroup.toArray() as (Y.XmlElement | Y.XmlText)[]),
    );
  } else {
    live.insert(live.length, clones(added.toArray() as (Y.XmlElement | Y.XmlText)[]));
  }
}
