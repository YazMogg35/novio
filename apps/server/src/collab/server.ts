import { Database as DatabaseExtension } from '@hocuspocus/extension-database';
import { Server, type Connection } from '@hocuspocus/server';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { pageContents, pageMentions, pageVersions, pages, sessions, users } from '@novio/db';
import * as Y from 'yjs';
import { PAGE_FRAGMENT, pageDocumentName } from '@novio/shared';
import type { Redis } from 'ioredis';
import { PAGE_EVENTS_CHANNEL, type PageEvent } from '../lib/events';
import { notifyUsers } from '../modules/notify-users';
import type { AppContext } from '../context';
import { revokedKey } from '../plugins/auth';
import { saveProjections } from '../modules/pages/projections';
import { loadPage, pageAccess } from '../modules/pages/service';
import { scheduleIndex } from '../ai/jobs';
import { extractDocument, type ExtractedContent } from './extract';
import { restoreWhiteboard } from './whiteboard';
import { appendFragment } from '../modules/pages/content';

export interface CollabContext {
  userId: string;
  pageId: string;
  /** Session of a client connection (none for the server's own direct connections). */
  sessionId?: string;
}

/** Tells the client to authenticate again on the same socket (close code of Hocuspocus). */
const RESET = { code: 4205, reason: 'Reset Connection' };

/** Document names are `page:<uuid>`. */
export const parseDocumentName = (name: string) => {
  const match = /^page:([0-9a-f-]{36})$/i.exec(name);
  return match ? match[1]! : null;
};

/**
 * Yjs sync server. Clients authenticate with their access token; the Yjs state is persisted
 * in page_contents.ydoc together with derived projections (plain text for search, page links).
 */
export function createCollabServer(ctx: AppContext) {
  let subscriber: Redis | null = null;
  let recheckTimer: ReturnType<typeof setInterval> | null = null;
  let rechecking = false;

  /** Closes the open connections matching the test: these clients must authenticate again. */
  const closeWhere = (test: (connection: Connection) => boolean) => {
    for (const document of server.hocuspocus.documents.values())
      for (const connection of [...document.connections.keys()])
        if (test(connection)) connection.close(RESET);
  };
  const contextOf = (connection: Connection) => connection.context as Partial<CollabContext>;

  /**
   * Access is granted when a document is opened: connections that stay open are checked again
   * regularly, so that a session that ended (whatever the reason) or a page that is no longer
   * accessible (removed from the workspace, page made private, share removed) does not keep
   * receiving and writing changes. Events close them at once in the common cases; this is the
   * safety net.
   */
  async function recheckConnections() {
    const open: { connection: Connection; context: Required<CollabContext> }[] = [];
    for (const document of server.hocuspocus.documents.values())
      for (const connection of document.connections.keys()) {
        const context = contextOf(connection);
        if (context.sessionId && context.userId && context.pageId)
          open.push({ connection, context: context as Required<CollabContext> });
      }
    if (open.length === 0) return;
    const alive = new Set(
      (
        await ctx.db
          .select({ id: sessions.id })
          .from(sessions)
          .innerJoin(users, eq(users.id, sessions.userId))
          .where(
            and(
              inArray(sessions.id, [...new Set(open.map((o) => o.context.sessionId))]),
              isNull(sessions.revokedAt),
              gt(sessions.expiresAt, new Date()),
              isNull(users.disabledAt),
            ),
          )
      ).map((s) => s.id),
    );
    /** "user:page" → read-only state the connection should have, or null without access. */
    const expected = new Map<string, boolean | null>();
    for (const { connection, context } of open) {
      const key = `${context.userId}:${context.pageId}`;
      if (!expected.has(key))
        expected.set(
          key,
          await loadPage(ctx.db, context.pageId, context.userId).then(
            ({ page, access }) => access !== 'edit' || page.locked,
            () => null,
          ),
        );
      if (!alive.has(context.sessionId) || expected.get(key) !== connection.readOnly)
        connection.close(RESET);
    }
  }

  const server: Server<CollabContext> = new Server<CollabContext>({
    name: 'novio-collab',
    port: ctx.config.COLLAB_PORT,
    address: ctx.config.HOST,
    quiet: true,
    debounce: 2000,
    maxDebounce: 10000,
    websocketOptions: { maxPayload: 8 * 1024 * 1024 },

    async onAuthenticate({ token, documentName, connectionConfig }) {
      const pageId = parseDocumentName(documentName);
      if (!pageId) throw new Error('invalid document');
      const claims = await ctx.tokens.verifyAccess(token);
      // Connectors (MCP) only go through their tools, where the rights of the connection apply.
      if (claims.mcp) throw new Error('mcp token');
      if (await ctx.redis.exists(revokedKey(claims.sessionId))) throw new Error('revoked');
      const { page, access } = await loadPage(ctx.db, pageId, claims.userId);
      if (access !== 'edit' || page.locked) connectionConfig.readOnly = true;
      return { userId: claims.userId, pageId, sessionId: claims.sessionId };
    },

    // Access changes (lock, sharing) published by the API force clients to re-authenticate.
    async onListen() {
      subscriber = ctx.redis.duplicate();
      subscriber.on('message', (_channel, raw: string) => {
        try {
          const event = JSON.parse(raw) as PageEvent;
          if (event.type === 'flush') void flush(event.pageIds, event.replyKey);
          else if (event.type === 'restore')
            void restore(event.pageIds[0], event.versionId, event.userId, event.replyKey);
          else if (event.type === 'replace')
            void replace(event.pageIds[0], event.update, event.userId, event.replyKey);
          else if (event.type === 'append')
            void replace(event.pageIds[0], event.update, event.userId, event.replyKey, true);
          else if (event.type === 'sessions-revoked')
            closeWhere((c) => event.sessionIds.includes(contextOf(c).sessionId ?? ''));
          else if (event.type === 'users-changed')
            closeWhere((c) => event.userIds.includes(contextOf(c).userId ?? ''));
          else
            for (const id of event.pageIds)
              server.hocuspocus.closeConnections(pageDocumentName(id));
        } catch {
          /* ignore malformed events */
        }
      });
      await subscriber.subscribe(PAGE_EVENTS_CHANNEL);
      recheckTimer = setInterval(() => {
        if (rechecking) return;
        rechecking = true;
        void recheckConnections()
          .catch(() => {})
          .finally(() => (rechecking = false));
      }, ctx.config.COLLAB_RECHECK_SECONDS * 1000);
      recheckTimer.unref();
    },
    async onDestroy() {
      if (recheckTimer) clearInterval(recheckTimer);
      subscriber?.disconnect();
    },

    extensions: [
      new DatabaseExtension({
        fetch: async ({ documentName }) => {
          const pageId = parseDocumentName(documentName);
          if (!pageId) return null;
          const [row] = await ctx.db
            .select({ ydoc: pageContents.ydoc })
            .from(pageContents)
            .where(eq(pageContents.pageId, pageId));
          return row?.ydoc ? new Uint8Array(row.ydoc) : null;
        },
        store: async ({ documentName, state, document, lastContext }) => {
          const pageId = parseDocumentName(documentName);
          if (!pageId) return;
          const [page] = await ctx.db
            .select({
              id: pages.id,
              workspaceId: pages.workspaceId,
              title: pages.title,
              kind: pages.kind,
            })
            .from(pages)
            .where(and(eq(pages.id, pageId), isNull(pages.deletedAt)));
          if (!page) return;
          const extracted = extractDocument(document);
          const userId = (lastContext as Partial<CollabContext> | undefined)?.userId;
          await ctx.db.transaction(async (tx) => {
            await saveProjections(tx, page, extracted, Buffer.from(state));
            await tx
              .update(pages)
              .set({ lastEditedBy: userId ?? sql`${pages.lastEditedBy}`, updatedAt: new Date() })
              .where(eq(pages.id, pageId));
          });
          await snapshotIfDue(page, Buffer.from(state), extracted, userId ?? null);
          await scheduleIndex(ctx, pageId);
          await handleMentions(pageId, extracted.userMentions, userId ?? null);
        },
      }),
    ],
  });

  /** Periodic snapshot for the version history (at most every VERSION_INTERVAL_MINUTES, only if changed). */
  async function snapshotIfDue(
    page: { id: string; title: string; kind: string },
    state: Buffer,
    extracted: ExtractedContent,
    userId: string | null,
  ) {
    const [last] = await ctx.db
      .select({
        createdAt: pageVersions.createdAt,
        contentText: pageVersions.contentText,
        title: pageVersions.title,
        ydoc: pageVersions.ydoc,
      })
      .from(pageVersions)
      .where(eq(pageVersions.pageId, page.id))
      .orderBy(desc(pageVersions.createdAt))
      .limit(1);
    // A whiteboard may hold drawings without any text: compared on the document itself.
    const whiteboard = page.kind === 'whiteboard';
    if (!last && !extracted.text && !(whiteboard && Y.decodeStateVector(stateVector(state)).size))
      return;
    if (last) {
      const due =
        Date.now() - last.createdAt.getTime() >= ctx.config.VERSION_INTERVAL_MINUTES * 60_000;
      const changed =
        last.contentText !== extracted.text ||
        last.title !== page.title ||
        (whiteboard && !sameState(last.ydoc, state));
      if (!due || !changed) return;
    }
    await ctx.db.insert(pageVersions).values({
      pageId: page.id,
      ydoc: state,
      title: page.title,
      contentText: extracted.text,
      fileIds: extracted.fileIds,
      createdBy: userId,
    });
  }

  /**
   * Restores a version into the live document: the current state is saved as a version first, then
   * the document content is replaced in a normal Yjs transaction, so every open editor receives it
   * and nothing in the history is lost. Comment threads are kept.
   */
  async function restore(pageId: string, versionId: string, userId: string, replyKey: string) {
    let reply = 'ok';
    let before: { state: Buffer; extracted: ExtractedContent } | null = null;
    try {
      const [version] = await ctx.db
        .select()
        .from(pageVersions)
        .where(and(eq(pageVersions.id, versionId), eq(pageVersions.pageId, pageId)));
      if (!version) throw new Error('version not found');
      const snapshot = new Y.Doc();
      Y.applyUpdate(snapshot, new Uint8Array(version.ydoc));
      const connection = await server.hocuspocus.openDirectConnection(pageDocumentName(pageId), {
        userId,
        pageId,
      });
      try {
        await connection.transact((document) => {
          const live = document.getXmlFragment(PAGE_FRAGMENT);
          const extracted = extractDocument(document);
          before = { state: Buffer.from(Y.encodeStateAsUpdate(document)), extracted };
          const source = snapshot.getXmlFragment(PAGE_FRAGMENT);
          live.delete(0, live.length);
          live.insert(
            0,
            source.toArray().map((node) => (node as Y.XmlElement | Y.XmlText).clone()),
          );
          restoreWhiteboard(snapshot, document);
        });
      } finally {
        await connection.disconnect();
      }
      const saved = before as { state: Buffer; extracted: ExtractedContent } | null;
      if (saved) {
        const [page] = await ctx.db
          .select({ title: pages.title })
          .from(pages)
          .where(eq(pages.id, pageId));
        await ctx.db.insert(pageVersions).values({
          pageId,
          ydoc: saved.state,
          title: page?.title ?? '',
          contentText: saved.extracted.text,
          fileIds: saved.extracted.fileIds,
          reason: 'restore',
          createdBy: userId,
        });
      }
      snapshot.destroy();
    } catch (err) {
      console.error('[novio] restore failed', err);
      reply = `error: ${(err as Error).message}`;
    } finally {
      await ctx.redis.multi().lpush(replyKey, reply).expire(replyKey, 30).exec();
    }
  }

  /**
   * Replaces the live document's fragment (e.g. a meeting transcript), or appends to it, then
   * acknowledges.
   */
  async function replace(
    pageId: string,
    update: string,
    userId: string,
    replyKey: string,
    append = false,
  ) {
    let reply = 'ok';
    const source = new Y.Doc();
    try {
      Y.applyUpdate(source, Buffer.from(update, 'base64'));
      const connection = await server.hocuspocus.openDirectConnection(pageDocumentName(pageId), {
        userId,
        pageId,
      });
      try {
        await connection.transact((document) => {
          if (append) return appendFragment(document, source);
          const live = document.getXmlFragment(PAGE_FRAGMENT);
          live.delete(0, live.length);
          live.insert(
            0,
            source
              .getXmlFragment(PAGE_FRAGMENT)
              .toArray()
              .map((node) => (node as Y.XmlElement | Y.XmlText).clone()),
          );
        });
      } finally {
        await connection.disconnect();
      }
    } catch (err) {
      console.error('[novio] replace failed', err);
      reply = `error: ${(err as Error).message}`;
    } finally {
      source.destroy();
      await ctx.redis.multi().lpush(replyKey, reply).expire(replyKey, 30).exec();
    }
  }

  /** Stores pending debounced edits of the given pages, then acknowledges on `replyKey`. */
  async function flush(pageIds: string[], replyKey: string) {
    const { debouncer } = server.hocuspocus;
    await Promise.all(
      pageIds.map(async (id) => {
        const debounceId = `onStoreDocument-${pageDocumentName(id)}`;
        if (debouncer.isDebounced(debounceId)) await debouncer.executeNow(debounceId);
      }),
    ).catch((err: unknown) => console.error('[novio] flush failed', err));
    await ctx.redis.multi().lpush(replyKey, '1').expire(replyKey, 30).exec();
  }

  /** Notifies newly mentioned users (once per page) who can actually see the page. */
  async function handleMentions(pageId: string, mentioned: string[], actorId: string | null) {
    const known = await ctx.db.select().from(pageMentions).where(eq(pageMentions.pageId, pageId));
    const knownIds = new Set(known.map((m) => m.userId));
    const removed = known.filter((m) => !mentioned.includes(m.userId)).map((m) => m.userId);
    if (removed.length) {
      await ctx.db
        .delete(pageMentions)
        .where(and(eq(pageMentions.pageId, pageId), inArray(pageMentions.userId, removed)));
    }
    const fresh = mentioned.filter((id) => !knownIds.has(id));
    if (!fresh.length) return;
    const allowed: string[] = [];
    for (const id of fresh) {
      if (await pageAccess(ctx.db, pageId, id).catch(() => null)) allowed.push(id);
    }
    if (!allowed.length) return;
    await ctx.db
      .insert(pageMentions)
      .values(allowed.map((userId) => ({ pageId, userId })))
      .onConflictDoNothing();
    await notifyUsers(ctx, { type: 'mention', pageId, actorId, userIds: allowed });
  }

  return server;
}

const stateVector = (state: Uint8Array) => Y.encodeStateVectorFromUpdate(state);

/** Whether two document states hold the same edits (same state vector). */
function sameState(a: Uint8Array, b: Uint8Array) {
  const left = Y.decodeStateVector(stateVector(a));
  const right = Y.decodeStateVector(stateVector(b));
  return (
    left.size === right.size && [...left].every(([client, clock]) => right.get(client) === clock)
  );
}
