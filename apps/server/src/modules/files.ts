import { createHash } from 'node:crypto';
import { PassThrough, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { files, pages } from '@novio/db';
import { errorResponse, fileSchema, idParams, workspaceParams, type FileInfo } from '@novio/shared';
import { v7 as uuidv7 } from 'uuid';
import type { AppContext } from '../context';
import { hmac, safeEqual } from '../lib/crypto';
import { AppError, badRequest, forbidden, notFound } from '../lib/errors';
import { requireAuth } from '../plugins/auth';
import { canEdit, pageAccess } from './pages/service';
import { getMemberRole } from './workspaces/service';

const URL_TTL_SECONDS = 3600;
/** Types rendered inline by browsers; everything else is served as an attachment. */
const INLINE_TYPES =
  /^(image\/(png|jpe?g|gif|webp|avif)|application\/pdf|video\/(mp4|webm)|audio\/(mpeg|ogg|wav))$/;

export function signFileUrl(ctx: AppContext, fileId: string, now = Date.now()) {
  // Round expiry to the TTL window so that URLs stay stable (and cacheable) for a while.
  const exp = Math.ceil(now / 1000 / URL_TTL_SECONDS) * URL_TTL_SECONDS + URL_TTL_SECONDS;
  const sig = hmac(ctx.config.JWT_SECRET, `file:${fileId}:${exp}`);
  return {
    url: `/api/files/${fileId}/content?exp=${exp}&sig=${sig}`,
    expiresAt: new Date(exp * 1000),
  };
}

function toFileDto(ctx: AppContext, f: typeof files.$inferSelect): FileInfo {
  return {
    id: f.id,
    workspaceId: f.workspaceId,
    pageId: f.pageId,
    filename: f.filename,
    mime: f.mime,
    size: f.size,
    createdAt: f.createdAt.toISOString(),
    url: signFileUrl(ctx, f.id).url,
  };
}

const sanitizeFilename = (name: string) =>
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  name.replace(/[\u0000-\u001f\u007f/\\]/g, '_').slice(0, 255) || 'fichier';

export function fileRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    const tags = ['files'];
    const maxBytes = ctx.config.MAX_UPLOAD_MB * 1024 * 1024;

    app.post(
      '/workspaces/:workspaceId/files',
      {
        onRequest: app.authenticate,
        schema: {
          tags,
          summary:
            'Téléverser un fichier (multipart/form-data : champ `file`, `pageId` optionnel avant le fichier)',
          consumes: ['multipart/form-data'],
          params: workspaceParams,
          response: { 201: fileSchema, 400: errorResponse, 413: errorResponse },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { workspaceId } = req.params;
        const role = await getMemberRole(ctx.db, workspaceId, userId);
        if (!req.isMultipart()) throw badRequest('multipart/form-data attendu');

        // Members may upload anywhere; guests only into a page they can edit (field `pageId`).
        let allowed = canEdit(role);
        let pageId: string | null = null;
        for await (const part of req.parts({ limits: { fileSize: maxBytes, files: 1 } })) {
          if (part.type === 'field') {
            if (part.fieldname === 'pageId' && typeof part.value === 'string' && part.value) {
              const parsed = z.uuid().safeParse(part.value);
              if (!parsed.success) throw badRequest('pageId invalide');
              const [page] = await ctx.db
                .select({ id: pages.id })
                .from(pages)
                .where(
                  and(
                    eq(pages.id, parsed.data),
                    eq(pages.workspaceId, workspaceId),
                    isNull(pages.deletedAt),
                  ),
                );
              if (!page) throw badRequest('Page introuvable');
              if ((await pageAccess(ctx.db, page.id, userId)) !== 'edit') {
                throw forbidden('Accès en lecture seule');
              }
              allowed = true;
              pageId = page.id;
            }
            continue;
          }

          if (!allowed) throw forbidden('Accès en lecture seule');
          const id = uuidv7();
          const key = `${workspaceId}/${id}`;
          const mime = /^[\w.+-]+\/[\w.+-]+$/.test(part.mimetype)
            ? part.mimetype
            : 'application/octet-stream';
          const hash = createHash('sha256');
          let size = 0;
          const meter = new Transform({
            transform(chunk: Buffer, _enc, cb) {
              size += chunk.length;
              hash.update(chunk);
              cb(null, chunk);
            },
          });
          const body = new PassThrough();
          const upload = ctx.storage.put(key, body, mime);
          await Promise.all([pipeline(part.file, meter, body), upload]);
          if (part.file.truncated) {
            await ctx.storage.delete(key);
            throw new AppError(
              413,
              'FILE_TOO_LARGE',
              `Fichier trop volumineux (max ${ctx.config.MAX_UPLOAD_MB} Mo)`,
            );
          }
          const [row] = await ctx.db
            .insert(files)
            .values({
              id,
              workspaceId,
              pageId,
              uploaderId: userId,
              storage: ctx.storage.driver,
              storageKey: key,
              filename: sanitizeFilename(part.filename),
              mime,
              size,
              sha256: hash.digest('hex'),
            })
            .returning();
          reply.code(201);
          return toFileDto(ctx, row!);
        }
        throw badRequest('Aucun fichier reçu');
      },
    );

    app.get(
      '/files/:id',
      {
        onRequest: app.authenticate,
        schema: {
          tags,
          summary: 'Métadonnées + URL signée',
          params: idParams,
          response: { 200: fileSchema, 404: errorResponse },
        },
      },
      async (req) => {
        const { userId } = requireAuth(req);
        const [file] = await ctx.db
          .select()
          .from(files)
          .where(and(eq(files.id, req.params.id), isNull(files.deletedAt)));
        if (!file) throw notFound('Fichier introuvable');
        await getMemberRole(ctx.db, file.workspaceId, userId).catch(() => {
          throw notFound('Fichier introuvable');
        });
        return toFileDto(ctx, file);
      },
    );

    app.get(
      '/files/:id/content',
      {
        schema: {
          tags,
          summary: 'Contenu du fichier (URL signée, sans en-tête Authorization)',
          params: idParams,
          querystring: z.object({ exp: z.coerce.number().int(), sig: z.string().max(100) }),
        },
      },
      async (req, reply) => {
        const { exp, sig } = req.query;
        const expected = hmac(ctx.config.JWT_SECRET, `file:${req.params.id}:${exp}`);
        if (exp * 1000 < Date.now() || !safeEqual(sig, expected))
          throw forbidden('Lien expiré ou invalide', 'INVALID_SIGNATURE');
        const [file] = await ctx.db
          .select()
          .from(files)
          .where(and(eq(files.id, req.params.id), isNull(files.deletedAt)));
        if (!file) throw notFound('Fichier introuvable');
        const stream = await ctx.storage.get(file.storageKey);
        const disposition = INLINE_TYPES.test(file.mime) ? 'inline' : 'attachment';
        return reply
          .header('content-type', file.mime)
          .header('content-length', file.size)
          .header(
            'content-disposition',
            `${disposition}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
          )
          .header('cache-control', 'private, max-age=3600')
          .header('x-content-type-options', 'nosniff')
          .header(
            'content-security-policy',
            "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
          )
          .send(stream);
      },
    );
  };
}
