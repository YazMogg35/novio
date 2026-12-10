import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { sql } from 'drizzle-orm';
import Fastify, { type FastifyError, type FastifyRequest } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { z } from 'zod';
import { trustProxyValue } from './config';
import type { AppContext } from './context';
import { AppError } from './lib/errors';
import { adminRoutes } from './modules/admin';
import { aiAdminRoutes, aiRoutes } from './modules/ai';
import { authRoutes } from './modules/auth/routes';
import { fileRoutes } from './modules/files';
import { jobRoutes } from './modules/jobs';
import { meRoutes } from './modules/me';
import { notificationRoutes } from './modules/notifications';
import { pagePermissionRoutes } from './modules/pages/permissions';
import { versionRoutes } from './modules/pages/versions';
import { pageContentRoutes } from './modules/pages/content';
import { libraryRoutes } from './modules/library';
import { mcpRoutes } from './modules/mcp';
import { oauthDiscoveryRoutes, oauthRoutes } from './modules/oauth';
import { publicLinkRoutes, publicRoutes } from './modules/public';
import { databaseRoutes } from './modules/databases';
import { journalRoutes } from './modules/journal';
import { meetingRoutes } from './modules/meetings';
import { pagePropertiesRoutes } from './modules/page-properties';
import { pageRoutes } from './modules/pages/routes';
import { passkeyManagementRoutes } from './modules/passkeys';
import { realtimeRoutes } from './modules/realtime';
import { searchRoutes } from './modules/search';
import { inviteRoutes, workspaceRoutes } from './modules/workspaces/routes';
import { authPlugin } from './plugins/auth';

export const APP_VERSION = process.env.NOVIO_VERSION ?? '0.1.0';

/** PostgreSQL: invalid byte sequence / text representation / date, untranslatable character. */
const INVALID_INPUT_CODES = new Set(['22021', '22P02', '22007', '22008', '22P05']);

/** Tokens carried by the address (invitations, public links) are not written to the logs. */
const withoutTokens = (url: string) =>
  url.replace(/\/(api\/(?:invites|public)|invite|s)\/[^/?#]+/g, '/$1/[masqué]');

export async function buildApp(ctx: AppContext, opts: { logger?: boolean } = {}) {
  const { config } = ctx;
  const app = Fastify({
    logger:
      opts.logger === false
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              'res.headers["set-cookie"]',
            ],
            serializers: {
              req: (req: FastifyRequest) => ({
                method: req.method,
                url: withoutTokens(req.url),
                host: req.host,
                remoteAddress: req.ip,
                remotePort: req.socket?.remotePort,
              }),
            },
            ...(config.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
          },
    trustProxy: trustProxyValue(config.TRUST_PROXY),
    bodyLimit: 2 * 1024 * 1024,
    disableRequestLogging: config.NODE_ENV === 'test',
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Données invalides',
          details: err.validation.map((v) => ({ path: v.instancePath, message: v.message })),
        },
      });
    }
    if (err instanceof AppError) {
      return reply
        .code(err.statusCode)
        .send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    // Input that passed validation but that the database cannot store (NUL character, impossible
    // date, malformed identifier): an error of the request, not of the server.
    const dbCode = (err as { cause?: { code?: unknown } }).cause?.code;
    if (typeof dbCode === 'string' && INVALID_INPUT_CODES.has(dbCode)) {
      req.log.warn({ err }, 'input refused by the database');
      return reply
        .code(400)
        .send({ error: { code: 'VALIDATION_ERROR', message: 'Données invalides' } });
    }
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'unhandled error');
    return reply.code(status).send({
      error: {
        code: status === 429 ? 'RATE_LIMITED' : (err.code ?? 'INTERNAL_ERROR'),
        message: status >= 500 ? 'Erreur interne du serveur' : err.message || 'Requête refusée',
      },
    });
  });

  app.setNotFoundHandler((_req, reply) =>
    reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route introuvable' } }),
  );

  // The SPA's CSP is set by the web server (Caddy); the API only serves JSON and files.
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });
  await app.register(cors, {
    origin: config.corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    max: config.RATE_LIMIT_GLOBAL_PER_MINUTE,
    timeWindow: '1 minute',
    redis: ctx.redis,
    nameSpace: 'novio-rl:',
    keyGenerator: (req) => req.ip,
    errorResponseBuilder: (_req, context) =>
      new AppError(
        429,
        'RATE_LIMITED',
        `Trop de requêtes, réessayez dans ${Math.ceil(context.ttl / 1000)} s`,
      ),
  });
  await app.register(multipart);
  await app.register(authPlugin, { ctx });

  if (config.SWAGGER_ENABLED) {
    await app.register(swagger, {
      openapi: {
        info: {
          title: 'Novio API',
          version: APP_VERSION,
          description:
            'API REST de Novio. Authentification : `Authorization: Bearer <accessToken>` (15 min). Le refresh token est envoyé en cookie httpOnly pour le web, ou dans le corps pour les applications natives (`device.type` = `ios` | `android`).',
        },
        servers: [{ url: config.PUBLIC_URL }],
        components: {
          securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
        },
        security: [{ bearerAuth: [] }],
      },
      transform: jsonSchemaTransform,
    });
    await app.register(swaggerUi, { routePrefix: '/api/docs', staticCSP: true });
  }

  app.get(
    '/api/health',
    {
      config: { rateLimit: false },
      schema: {
        tags: ['system'],
        summary: 'État du service',
        security: [],
        response: {
          200: z.object({ status: z.literal('ok'), version: z.string() }),
          503: z.object({
            status: z.literal('error'),
            version: z.string(),
            failing: z.array(z.string()),
          }),
        },
      },
    },
    async (_req, reply) => {
      const failing: string[] = [];
      await ctx.db.execute(sql`SELECT 1`).catch(() => failing.push('database'));
      await ctx.redis.ping().catch(() => failing.push('redis'));
      if (failing.length)
        return reply.code(503).send({ status: 'error' as const, version: APP_VERSION, failing });
      return { status: 'ok' as const, version: APP_VERSION };
    },
  );

  await app.register(authRoutes(ctx), { prefix: '/api/auth' });
  await app.register(meRoutes(ctx), { prefix: '/api/me' });
  await app.register(passkeyManagementRoutes(ctx), { prefix: '/api/me/passkeys' });
  await app.register(workspaceRoutes(ctx), { prefix: '/api/workspaces' });
  await app.register(inviteRoutes(ctx), { prefix: '/api/invites' });
  await app.register(pageRoutes(ctx), { prefix: '/api' });
  await app.register(databaseRoutes(ctx), { prefix: '/api' });
  await app.register(journalRoutes(ctx), { prefix: '/api' });
  await app.register(meetingRoutes(ctx), { prefix: '/api' });
  await app.register(pagePropertiesRoutes(ctx), { prefix: '/api' });
  await app.register(pagePermissionRoutes(ctx), { prefix: '/api/pages' });
  await app.register(versionRoutes(ctx), { prefix: '/api/pages' });
  await app.register(pageContentRoutes(ctx), { prefix: '/api/pages' });
  await app.register(libraryRoutes(ctx), { prefix: '/api' });
  await app.register(oauthDiscoveryRoutes(ctx));
  await app.register(oauthRoutes(ctx), { prefix: '/api/oauth' });
  await app.register(mcpRoutes(ctx), { prefix: '/api/mcp' });
  await app.register(publicLinkRoutes(ctx), { prefix: '/api/pages' });
  await app.register(publicRoutes(ctx), { prefix: '/api/public' });
  await app.register(notificationRoutes(ctx), { prefix: '/api/notifications' });
  await app.register(fileRoutes(ctx), { prefix: '/api' });
  await app.register(searchRoutes(ctx), { prefix: '/api' });
  await app.register(jobRoutes(ctx), { prefix: '/api' });
  await app.register(realtimeRoutes(ctx), { prefix: '/api/events' });
  await app.register(adminRoutes(ctx), { prefix: '/api/admin' });
  await app.register(aiAdminRoutes(ctx), { prefix: '/api/admin/ai' });
  await app.register(aiRoutes(ctx), { prefix: '/api/ai' });

  return app;
}

export type App = Awaited<ReturnType<typeof buildApp>>;
