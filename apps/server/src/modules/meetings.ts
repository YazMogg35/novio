// Meeting recordings: upload (audio recorded in the browser / the app), then transcription and
// summary in the background (ai/meeting.ts). The meeting page is created at once, in the user's
// private "Réunions" folder, and filled when the job is done.
import * as Y from 'yjs';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { jobs, pageContents, pages } from '@novio/db';
import {
  errorResponse,
  meetingCreatedSchema,
  PAGE_FRAGMENT,
  positionAfter,
  workspaceParams,
} from '@novio/shared';
import { v7 as uuidv7 } from 'uuid';
import { placeholderBlocks } from '../ai/meeting';
import { assertQuota, getAiSettings, requireFeature, resolveFeature } from '../ai/settings';
import { extractContent } from '../collab/extract';
import type { AppContext } from '../context';
import { AppError, badRequest, forbidden } from '../lib/errors';
import { publishWorkspaceEvent } from '../lib/events';
import { storeBuffer } from '../lib/file-store';
import { MEETING_JOB } from '../lib/jobs';
import { getConverter } from '../markdown/schema';
import { requireAuth } from '../plugins/auth';
import { ensureSystemFolder } from './journal';
import { saveProjections } from './pages/projections';
import { canEdit, lastPosition } from './pages/service';
import { getMemberRole } from './workspaces/service';

const AUDIO_EXT = /\.(webm|weba|ogg|opus|m4a|mp4|mp3|wav|aac)$/i;

export function meetingRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('onRequest', app.authenticate);

    app.post(
      '/workspaces/:workspaceId/meetings',
      {
        schema: {
          tags: ['ai'],
          summary:
            'Envoyer l’enregistrement d’une réunion (transcription et résumé en tâche de fond)',
          description:
            'multipart/form-data : `title` (titre de la page, ex. « Réunion du 2 déc. 2026 à 14:05 »), puis `audio` (webm, ogg, m4a, mp3, wav). La page est créée aussitôt dans le dossier « Réunions » ; la tâche renvoyée la remplit.',
          consumes: ['multipart/form-data'],
          params: workspaceParams,
          response: {
            201: meetingCreatedSchema,
            400: errorResponse,
            404: errorResponse,
            413: errorResponse,
          },
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        const { workspaceId } = req.params;
        const role = await getMemberRole(ctx.db, workspaceId, userId);
        if (!canEdit(role)) throw forbidden('Réservé aux membres de l’espace');
        const settings = await getAiSettings(ctx);
        requireFeature(await resolveFeature(ctx, 'transcribe', settings));
        await assertQuota(ctx, userId, settings);
        if (!req.isMultipart()) throw badRequest('multipart/form-data attendu');

        let title = 'Réunion';
        let audio: { name: string; data: Buffer } | null = null;
        const maxBytes = ctx.config.MAX_MEETING_MB * 1024 * 1024;
        for await (const part of req.parts({ limits: { fileSize: maxBytes, files: 1 } })) {
          if (part.type === 'field') {
            if (part.fieldname === 'title' && typeof part.value === 'string' && part.value.trim())
              title = part.value.trim().slice(0, 200);
            continue;
          }
          const data = await part.toBuffer().catch(() => {
            throw new AppError(
              413,
              'FILE_TOO_LARGE',
              `Enregistrement trop volumineux (max ${ctx.config.MAX_MEETING_MB} Mo)`,
            );
          });
          const name = part.filename || 'reunion.webm';
          if (!AUDIO_EXT.test(name)) throw badRequest('Format audio non pris en charge');
          audio = { name, data };
        }
        if (!audio || audio.data.length === 0) throw badRequest('Aucun enregistrement reçu');

        const page = await ctx.db.transaction(async (tx) => {
          const folderId = await ensureSystemFolder(
            tx,
            workspaceId,
            userId,
            'meetings',
            'Réunions',
            '🎙️',
          );
          const [created] = await tx
            .insert(pages)
            .values({
              workspaceId,
              parentId: folderId,
              position: positionAfter(await lastPosition(tx, workspaceId, folderId, userId)),
              title,
              icon: '🎙️',
              visibility: 'private',
              ownerId: userId,
              createdBy: userId,
              lastEditedBy: userId,
            })
            .returning();
          await tx.insert(pageContents).values({ pageId: created!.id, fileIds: [] });
          return created!;
        });
        // ".weba": served as audio/webm (the browser records WebM/Opus).
        const filename = `${title.replace(/[/\\:*?"<>|]/g, '-')}${audio.name.endsWith('.webm') ? '.weba' : audio.name.slice(audio.name.lastIndexOf('.'))}`;
        const file = await storeBuffer(ctx, {
          workspaceId,
          pageId: page.id,
          uploaderId: userId,
          filename,
          data: audio.data,
        });
        // Placeholder (the recording, and "transcription in progress").
        const doc = getConverter().blocksToYDoc(
          placeholderBlocks(file.id, filename) as never,
          PAGE_FRAGMENT,
        );
        await saveProjections(
          ctx.db,
          { id: page.id, workspaceId },
          extractContent(doc.getXmlFragment(PAGE_FRAGMENT)),
          Buffer.from(Y.encodeStateAsUpdate(doc)),
        );
        doc.destroy();

        const jobId = uuidv7();
        await ctx.db.insert(jobs).values({
          id: jobId,
          workspaceId,
          userId,
          type: 'meeting',
          params: { pageId: page.id, fileId: file.id, title },
        });
        await ctx.queue.add(
          MEETING_JOB,
          { jobId },
          { attempts: 1, removeOnComplete: 100, removeOnFail: 100 },
        );
        await publishWorkspaceEvent(ctx.redis, workspaceId, {
          type: 'pages-changed',
          pageIds: [page.id],
        });
        reply.code(201);
        return { pageId: page.id, jobId };
      },
    );
  };
}
