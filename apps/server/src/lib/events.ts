import type { Redis } from 'ioredis';
import { randomToken } from './crypto';

/** Redis channel used by the API to talk to the collaboration server. */
export const PAGE_EVENTS_CHANNEL = 'novio:page-events';

export type PageEvent =
  /** Access or lock state changed: open connections must re-authenticate. */
  | { type: 'access-changed'; pageIds: string[] }
  /** Persist pending (debounced) edits now, then push to `replyKey`. */
  | { type: 'flush'; pageIds: string[]; replyKey: string }
  /** Replace the live document with a stored version, then push "ok" / an error to `replyKey`. */
  | { type: 'restore'; pageIds: [string]; versionId: string; userId: string; replyKey: string }
  /** Replaces the content of a page (Yjs update of a document holding the new fragment). */
  | { type: 'replace'; pageIds: [string]; update: string; userId: string; replyKey: string }
  /** Appends blocks at the end of a page (same encoding as "replace"). */
  | { type: 'append'; pageIds: [string]; update: string; userId: string; replyKey: string }
  /** Sessions ended (logout, revocation, disabled account): their connections are closed. */
  | { type: 'sessions-revoked'; sessionIds: string[] }
  /** Rights of these people changed (workspace role, removal): they must re-authenticate. */
  | { type: 'users-changed'; userIds: string[] };

/** Returns the number of collaboration servers that received the event. */
export async function publishPageEvent(redis: Redis, event: PageEvent): Promise<number> {
  return redis.publish(PAGE_EVENTS_CHANNEL, JSON.stringify(event));
}

/**
 * Asks the collaboration server to store pending edits of these pages and waits (bounded) for it,
 * so that copies / exports include what was typed in the last seconds.
 */
export async function flushPages(
  redis: Redis,
  pageIds: string[],
  timeoutSeconds = 3,
): Promise<void> {
  if (pageIds.length === 0) return;
  const replyKey = `flush-reply:${randomToken(12)}`;
  const listeners = await publishPageEvent(redis, { type: 'flush', pageIds, replyKey });
  if (listeners === 0) return;
  const waiter = redis.duplicate();
  try {
    for (let i = 0; i < listeners; i++) {
      if (!(await waiter.blpop(replyKey, timeoutSeconds))) break;
    }
  } finally {
    waiter.disconnect();
  }
}

// ------------------------------------------------------------------ live updates (SSE)

/** Sent to everyone connected to a workspace; clients re-fetch with their own permissions. */
export type WorkspaceEvent =
  { type: 'pages-changed'; pageIds: string[] } | { type: 'workspace-changed' };

/** Sent to all devices of one user. */
export type UserEvent =
  | { type: 'notifications-changed' }
  | { type: 'jobs-changed' }
  | { type: 'workspaces-changed' }
  | { type: 'pages-changed'; pageIds: string[] };

export const workspaceChannel = (workspaceId: string) => `novio:ws:${workspaceId}`;
export const userChannel = (userId: string) => `novio:user:${userId}`;

export async function publishWorkspaceEvent(
  redis: Redis,
  workspaceId: string,
  event: WorkspaceEvent,
) {
  await redis.publish(workspaceChannel(workspaceId), JSON.stringify(event)).catch(() => 0);
}

export async function publishUserEvent(redis: Redis, userIds: string[], event: UserEvent) {
  const payload = JSON.stringify(event);
  await Promise.all(userIds.map((id) => redis.publish(userChannel(id), payload).catch(() => 0)));
}

/**
 * Sends a request to the collaboration server and waits for its reply.
 * Returns null when no collaboration server is listening (the caller may then act directly).
 */
export async function requestCollab(
  redis: Redis,
  build: (replyKey: string) => PageEvent,
  timeoutSeconds = 10,
): Promise<string | null> {
  const replyKey = `collab-reply:${randomToken(12)}`;
  const listeners = await publishPageEvent(redis, build(replyKey));
  if (listeners === 0) return null;
  const waiter = redis.duplicate();
  try {
    const res = await waiter.blpop(replyKey, timeoutSeconds);
    return res ? res[1] : 'error: timeout';
  } finally {
    waiter.disconnect();
  }
}
