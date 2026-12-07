import type { Redis } from 'ioredis';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppContext } from '../context';
import { userChannel, workspaceChannel } from '../lib/events';
import { requireAuth } from '../plugins/auth';
import { getMemberRole } from './workspaces/service';

type Listener = (payload: string) => void;

/** One Redis subscription per API process, fanned out to the open SSE streams. */
export class RealtimeHub {
  private subscriber: Redis | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(private readonly redis: Redis) {}

  private async ensure() {
    if (this.subscriber) return;
    this.subscriber = this.redis.duplicate();
    this.subscriber.on('pmessage', (_pattern, channel: string, payload: string) => {
      for (const fn of this.listeners.get(channel) ?? []) fn(payload);
    });
    await this.subscriber.psubscribe('novio:ws:*', 'novio:user:*');
  }

  async listen(channels: string[], fn: Listener): Promise<() => void> {
    await this.ensure();
    for (const c of channels) {
      if (!this.listeners.has(c)) this.listeners.set(c, new Set());
      this.listeners.get(c)!.add(fn);
    }
    return () => {
      for (const c of channels) {
        const set = this.listeners.get(c);
        set?.delete(fn);
        if (set?.size === 0) this.listeners.delete(c);
      }
    };
  }

  close() {
    this.subscriber?.disconnect();
    this.subscriber = null;
  }
}

const HEARTBEAT_MS = 25_000;

/**
 * `GET /api/events?workspaceId=` — Server-Sent Events stream of change notifications for the
 * current workspace and user. Clients read it with fetch() (Authorization header) and reconnect
 * when the server ends it, at the latest when the access token expires.
 */
export function realtimeRoutes(ctx: AppContext): FastifyPluginAsyncZod {
  return async (app) => {
    const hub = new RealtimeHub(ctx.redis);
    app.addHook('onClose', async () => hub.close());

    app.get(
      '/',
      {
        onRequest: app.authenticate,
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
        schema: {
          tags: ['system'],
          summary: 'Flux temps réel (Server-Sent Events) des changements',
          description:
            'Événements `pages-changed` (ids), `workspace-changed`, `workspaces-changed`, `notifications-changed`. Le client recharge les données concernées avec ses propres droits.',
          querystring: z.object({ workspaceId: z.uuid() }),
        },
      },
      async (req, reply) => {
        const { userId } = requireAuth(req);
        await getMemberRole(ctx.db, req.query.workspaceId, userId);

        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        res.write('retry: 3000\n\n');
        res.write(`event: ready\ndata: {}\n\n`);

        const unsubscribe = await hub.listen(
          [workspaceChannel(req.query.workspaceId), userChannel(userId)],
          (payload) => res.write(`data: ${payload}\n\n`),
        );
        const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
        // End with the access token so that revoked sessions stop receiving events.
        const expiry = setTimeout(() => res.end(), ctx.config.ACCESS_TOKEN_TTL * 1000);
        const cleanup = () => {
          clearInterval(heartbeat);
          clearTimeout(expiry);
          unsubscribe();
        };
        req.raw.on('close', cleanup);
      },
    );
  };
}
