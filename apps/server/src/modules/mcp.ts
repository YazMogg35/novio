// MCP connector (`/api/mcp`, Streamable HTTP, stateless): AI assistants (Claude, ChatGPT…) search,
// read and write the user's notes. Every tool calls the REST API with the caller's own access token
// (OAuth grant = session of type "mcp"): same permissions, validation and real-time events, narrowed
// by the rights of the connection (per workspace and type of content, `sessions.mcp_permissions`).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { pages, sessions } from '@novio/db';
import {
  FULL_MCP_PERMISSIONS,
  MCP_CATEGORIES,
  mcpAccessFor,
  mcpAllows,
  type McpCategory,
  type McpPermissions,
} from '@novio/shared';
import type {
  Database,
  DbProperty,
  DbRow,
  DbValue,
  Page,
  PageMarkdown,
  PageSummary,
  SearchResult,
  User,
  Workspace,
} from '@novio/shared';
import type { AppContext } from '../context';
import { MCP_INTERNAL_HEADER, mcpInternalSecret } from '../plugins/auth';

/** Metadata URL announced to clients without a valid token (RFC 9728). */
export const resourceMetadataUrl = (ctx: AppContext) =>
  `${ctx.config.PUBLIC_URL}/.well-known/oauth-protected-resource/api/mcp`;

class ApiCallError extends Error {}

type Api = <T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, body?: unknown) => Promise<T>;

/** Calls the REST API as the connected user. */
function apiAs(app: FastifyInstance, authorization: string, clientIp: string): Api {
  return async (method, url, body) => {
    const res = await app.inject({
      method,
      url,
      // Counted against the caller, not against one address shared by every connector.
      remoteAddress: clientIp,
      headers: {
        authorization,
        [MCP_INTERNAL_HEADER]: mcpInternalSecret,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
    });
    if (res.statusCode >= 400) {
      let message = `Erreur ${res.statusCode}`;
      try {
        message = (res.json() as { error?: { message?: string } }).error?.message ?? message;
      } catch {
        /* not JSON */
      }
      throw new ApiCallError(message);
    }
    return (res.statusCode === 204 ? undefined : res.json()) as never;
  };
}

const text = (value: unknown) => ({
  content: [
    {
      type: 'text' as const,
      text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
    },
  ],
});

/** Runs a tool, turning API errors into tool errors the assistant can read. */
async function run(fn: () => Promise<unknown>) {
  try {
    return text(await fn());
  } catch (err) {
    if (err instanceof ApiCallError) return { ...text(err.message), isError: true };
    throw err;
  }
}

/** Value of a database property as text, for the assistant. */
function displayValue(
  prop: DbProperty,
  value: DbValue | undefined,
): string | number | boolean | null {
  if (value === undefined || value === null || value === '') return null;
  const option = (id: string) => prop.options?.find((o) => o.id === id)?.name ?? id;
  if (prop.type === 'select' && typeof value === 'string') return option(value);
  if (prop.type === 'multi_select' && Array.isArray(value)) return value.map(option).join(', ');
  return Array.isArray(value) ? value.join(', ') : value;
}

/** Converts a value given by the assistant (option names, dates…) to the stored format. */
function storedValue(prop: DbProperty, input: unknown): DbValue {
  if (input === null || input === undefined || input === '') return null;
  const optionId = (name: string) => {
    const found = prop.options?.find((o) => o.name.toLowerCase() === name.trim().toLowerCase());
    if (!found)
      throw new ApiCallError(
        `Choix inconnu « ${name} » pour « ${prop.name} » (choix possibles : ${(prop.options ?? []).map((o) => o.name).join(', ') || 'aucun'})`,
      );
    return found.id;
  };
  switch (prop.type) {
    case 'number': {
      const n = typeof input === 'number' ? input : Number(String(input).replace(',', '.'));
      if (Number.isNaN(n)) throw new ApiCallError(`« ${prop.name} » attend un nombre`);
      return n;
    }
    case 'checkbox':
      return input === true || ['true', 'oui', 'yes', '1'].includes(String(input).toLowerCase());
    case 'select':
      return optionId(String(input));
    case 'multi_select':
      return (Array.isArray(input) ? input : String(input).split(',')).map((n) =>
        optionId(String(n)),
      );
    case 'created_time':
    case 'updated_time':
      throw new ApiCallError(`« ${prop.name} » est calculée automatiquement`);
    default:
      return String(input);
  }
}

const CATEGORY_LABEL: Record<McpCategory, string> = {
  pages: 'les pages',
  journal: 'le journal',
  databases: 'les bases de données',
  meetings: 'les notes de réunion',
};

/** Rights of the connection, and type of content of each page (from its ancestors). */
function connectionRights(ctx: AppContext, sessionId: string) {
  let permissions: Promise<McpPermissions> | undefined;
  const load = () =>
    (permissions ??= ctx.db
      .select({ value: sessions.mcpPermissions })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .then(([row]) => (row?.value as McpPermissions | null) ?? FULL_MCP_PERMISSIONS));
  const categories = new Map<string, Promise<(pageId: string) => McpCategory>>();
  const categoriesOf = (workspaceId: string) => {
    let found = categories.get(workspaceId);
    if (!found) {
      found = ctx.db
        .select({
          id: pages.id,
          parentId: pages.parentId,
          kind: pages.kind,
          systemRole: pages.systemRole,
          journalDate: pages.journalDate,
        })
        .from(pages)
        .where(eq(pages.workspaceId, workspaceId))
        .then((rows) => {
          const byId = new Map(rows.map((r) => [r.id, r]));
          const memo = new Map<string, McpCategory>();
          const category = (id: string, depth = 0): McpCategory => {
            const known = memo.get(id);
            if (known) return known;
            const row = byId.get(id);
            if (!row) return 'pages';
            const own: McpCategory | null =
              row.kind === 'database' || row.kind === 'db_row'
                ? 'databases'
                : row.systemRole === 'journal' || row.journalDate
                  ? 'journal'
                  : row.systemRole === 'meetings'
                    ? 'meetings'
                    : null;
            const result =
              own ?? (row.parentId && depth < 100 ? category(row.parentId, depth + 1) : 'pages');
            memo.set(id, result);
            return result;
          };
          return (pageId: string) => category(pageId);
        });
      categories.set(workspaceId, found);
    }
    return found;
  };

  const allows = async (workspaceId: string, category: McpCategory, needed: 'read' | 'write') =>
    mcpAllows(mcpAccessFor(await load(), workspaceId, category), needed);
  return {
    allows,
    categoryOf: async (workspaceId: string, pageId: string) =>
      (await categoriesOf(workspaceId))(pageId),
    /** Whether the connection may see anything in the workspace. */
    async reaches(workspaceId: string) {
      const p = await load();
      const access = p.workspaces[workspaceId] ?? p.default;
      return MCP_CATEGORIES.some((c) => access[c] !== 'none');
    },
    async require(workspaceId: string, category: McpCategory, needed: 'read' | 'write') {
      if (!(await allows(workspaceId, category, needed)))
        throw new ApiCallError(
          `Ce connecteur n’a pas le droit ${needed === 'read' ? 'de lire' : 'd’écrire dans'} ` +
            `${CATEGORY_LABEL[category]} de cet espace (réglage dans Novio : Paramètres › ` +
            'Connecteurs IA › Droits).',
        );
    },
  };
}

function buildServer(ctx: AppContext, api: Api, rights: ReturnType<typeof connectionRights>) {
  const server = new McpServer(
    { name: 'novio', title: 'Novio', version: process.env.NOVIO_VERSION ?? 'dev' },
    {
      instructions:
        'Novio est l’outil de notes de l’utilisateur (pages, dossiers, journal, bases de données). ' +
        'Commencez par list_workspaces si l’espace n’est pas connu, cherchez avec search_notes, ' +
        'lisez avec read_page. Les liens vers d’autres pages ont la forme novio:page/<id>. ' +
        'N’écrivez (create_page, append_to_page, add_journal_entry, add_database_row) que si ' +
        'l’utilisateur le demande.',
    },
  );
  const pageUrl = (p: { id: string; workspaceId: string }) =>
    `${ctx.config.PUBLIC_URL}/w/${p.workspaceId}/p/${p.id}`;
  const workspaces = () => api<Workspace[]>('GET', '/api/workspaces/');
  /** Active workspaces the connection may see something in. */
  const reachable = async () => {
    const list = (await workspaces()).filter((w) => !w.archivedAt);
    const ok = await Promise.all(list.map((w) => rights.reaches(w.id)));
    return list.filter((_, i) => ok[i]);
  };
  const requireWorkspace = async (workspaceId: string) => {
    if (!(await rights.reaches(workspaceId)))
      throw new ApiCallError('Ce connecteur n’a pas accès à cet espace.');
  };
  /** Keeps the items the connection may read. */
  const readable = async <T extends { id: string }>(workspaceId: string, items: T[]) => {
    const ok = await Promise.all(
      items.map(async (item) =>
        rights.allows(workspaceId, await rights.categoryOf(workspaceId, item.id), 'read'),
      ),
    );
    return items.filter((_, i) => ok[i]);
  };
  const readOnly = { readOnlyHint: true, openWorldHint: false };
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  server.registerTool(
    'list_workspaces',
    {
      title: 'Lister les espaces',
      description: 'Liste les espaces de travail de l’utilisateur (id, nom, rôle).',
      inputSchema: {},
      annotations: readOnly,
    },
    () =>
      run(async () => (await reachable()).map((w) => ({ id: w.id, name: w.name, role: w.role }))),
  );

  server.registerTool(
    'search_notes',
    {
      title: 'Rechercher dans les notes',
      description:
        'Recherche plein texte (titres et contenu, insensible aux accents) dans un espace, ou dans ' +
        'tous les espaces si workspace_id est omis. Les extraits entourent les correspondances de «« »».',
      inputSchema: {
        query: z.string().min(1).max(200).describe('Mots à chercher'),
        workspace_id: z.string().uuid().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: readOnly,
    },
    ({ query, workspace_id, limit }) =>
      run(async () => {
        if (workspace_id) await requireWorkspace(workspace_id);
        const ids = workspace_id ? [workspace_id] : (await reachable()).map((w) => w.id);
        const results = await Promise.all(
          ids.map(async (ws) =>
            (
              await readable(
                ws,
                await api<SearchResult[]>(
                  'GET',
                  `/api/workspaces/${ws}/search?q=${encodeURIComponent(query)}&limit=${limit ?? 10}`,
                ),
              )
            ).map((r) => ({ id: r.id, workspace_id: ws, title: r.title, snippet: r.snippet })),
          ),
        );
        const flat = results.flat();
        return flat.length ? flat : 'Aucun résultat.';
      }),
  );

  server.registerTool(
    'list_pages',
    {
      title: 'Parcourir les pages',
      description:
        'Liste les pages d’un espace (arborescence) : à la racine, ou les enfants de parent_id. ' +
        'kind vaut page, folder, whiteboard (tableau blanc), database ou db_row (ligne de base).',
      inputSchema: {
        workspace_id: z.string().uuid(),
        parent_id: z.string().uuid().optional().describe('Absent : pages à la racine'),
      },
      annotations: readOnly,
    },
    ({ workspace_id, parent_id }) =>
      run(async () => {
        await requireWorkspace(workspace_id);
        const all = await readable(
          workspace_id,
          await api<PageSummary[]>('GET', `/api/workspaces/${workspace_id}/pages`),
        );
        const childCount = new Map<string, number>();
        for (const p of all)
          if (p.parentId) childCount.set(p.parentId, (childCount.get(p.parentId) ?? 0) + 1);
        return all
          .filter((p) => (p.parentId ?? null) === (parent_id ?? null) && !p.isTemplate)
          .map((p) => ({
            id: p.id,
            title: p.title || 'Sans titre',
            kind: p.kind,
            children: childCount.get(p.id) ?? 0,
            updated_at: p.updatedAt,
          }));
      }),
  );

  server.registerTool(
    'read_page',
    {
      title: 'Lire une page',
      description:
        'Contenu d’une page en Markdown (avec son titre et son lien). Pour une base de données, ' +
        'utilisez query_database.',
      inputSchema: { page_id: z.string().uuid() },
      annotations: readOnly,
    },
    ({ page_id }) =>
      run(async () => {
        const page = await api<Page>('GET', `/api/pages/${page_id}`);
        await rights.require(
          page.workspaceId,
          await rights.categoryOf(page.workspaceId, page.id),
          'read',
        );
        if (page.kind === 'database')
          return `« ${page.title} » est une base de données : utilisez query_database avec database_id = ${page.id}.`;
        if (page.kind === 'folder') {
          return `« ${page.title} » est un dossier : utilisez list_pages avec parent_id = ${page.id}.`;
        }
        const content = await api<PageMarkdown>('GET', `/api/pages/${page_id}/markdown`);
        if (page.kind === 'whiteboard')
          content.markdown = `(Tableau blanc : textes présents, de haut en bas)\n\n${content.markdown || '(vide)'}`;
        const path = page.breadcrumb.map((b) => b.title || 'Sans titre').join(' › ');
        return [
          `# ${page.title || 'Sans titre'}`,
          `Lien : ${pageUrl(page)}${path ? `\nEmplacement : ${path}` : ''}`,
          `Modifiée le : ${page.updatedAt}`,
          '',
          content.markdown || '(page vide)',
        ].join('\n');
      }),
  );

  server.registerTool(
    'create_page',
    {
      title: 'Créer une page',
      description:
        'Crée une page (contenu en Markdown) dans un espace, à la racine (privée par défaut) ou ' +
        'sous parent_id (page, dossier ; dans une base, la page devient une ligne).',
      inputSchema: {
        workspace_id: z.string().uuid(),
        title: z.string().min(1).max(500),
        markdown: z.string().max(200_000).optional(),
        parent_id: z.string().uuid().optional(),
        shared: z
          .boolean()
          .optional()
          .describe('À la racine : visible par tous les membres de l’espace (sinon privée)'),
      },
      annotations: write,
    },
    ({ workspace_id, title, markdown, parent_id, shared }) =>
      run(async () => {
        await rights.require(
          workspace_id,
          parent_id ? await rights.categoryOf(workspace_id, parent_id) : 'pages',
          'write',
        );
        const page = await api<Page>('POST', `/api/workspaces/${workspace_id}/pages`, {
          title,
          ...(markdown ? { markdown } : {}),
          ...(parent_id
            ? { parentId: parent_id }
            : { visibility: shared ? 'workspace' : 'private' }),
        });
        return { id: page.id, title: page.title, url: pageUrl(page) };
      }),
  );

  server.registerTool(
    'append_to_page',
    {
      title: 'Ajouter à une page',
      description:
        'Ajoute du Markdown à la fin d’une page existante (les personnes qui ont la page ouverte le voient aussitôt).',
      inputSchema: { page_id: z.string().uuid(), markdown: z.string().min(1).max(200_000) },
      annotations: write,
    },
    ({ page_id, markdown }) =>
      run(async () => {
        const page = await api<Page>('GET', `/api/pages/${page_id}`);
        await rights.require(
          page.workspaceId,
          await rights.categoryOf(page.workspaceId, page.id),
          'write',
        );
        await api('POST', `/api/pages/${page_id}/append`, { markdown });
        return 'Contenu ajouté.';
      }),
  );

  server.registerTool(
    'add_journal_entry',
    {
      title: 'Écrire dans le journal',
      description:
        'Ajoute du Markdown à la note de journal d’un jour (créée au besoin, privée), aujourd’hui par défaut.',
      inputSchema: {
        workspace_id: z.string().uuid(),
        markdown: z.string().min(1).max(200_000),
        date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe('AAAA-MM-JJ (défaut : aujourd’hui)'),
      },
      annotations: write,
    },
    ({ workspace_id, markdown, date }) =>
      run(async () => {
        await rights.require(workspace_id, 'journal', 'write');
        const me = await api<User>('GET', '/api/me/');
        const locale = me.locale === 'en' ? 'en-US' : 'fr-FR';
        const day =
          date ??
          new Intl.DateTimeFormat('en-CA', { timeZone: process.env.TZ || undefined }).format(
            new Date(),
          );
        const label = new Intl.DateTimeFormat(locale, {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
          timeZone: 'UTC',
        }).format(new Date(`${day}T12:00:00Z`));
        const entry = await api<{ pageId: string }>(
          'PUT',
          `/api/workspaces/${workspace_id}/journal/${day}`,
          { title: label.charAt(0).toUpperCase() + label.slice(1) },
        );
        await api('POST', `/api/pages/${entry.pageId}/append`, { markdown });
        return {
          page_id: entry.pageId,
          date: day,
          url: pageUrl({ id: entry.pageId, workspaceId: workspace_id }),
        };
      }),
  );

  server.registerTool(
    'query_database',
    {
      title: 'Lire une base de données',
      description:
        'Propriétés (colonnes, avec les choix possibles) et lignes d’une base de données, valeurs en clair.',
      inputSchema: {
        database_id: z.string().uuid(),
        limit: z.number().int().min(1).max(500).optional(),
      },
      annotations: readOnly,
    },
    ({ database_id, limit }) =>
      run(async () => {
        const page = await api<Page>('GET', `/api/pages/${database_id}`);
        await rights.require(page.workspaceId, 'databases', 'read');
        const [db, rows] = await Promise.all([
          api<Database>('GET', `/api/databases/${database_id}`),
          api<DbRow[]>('GET', `/api/databases/${database_id}/rows`),
        ]);
        return {
          properties: db.properties.map((p) => ({
            name: p.name,
            type: p.type,
            ...(p.options ? { choices: p.options.map((o) => o.name) } : {}),
          })),
          total_rows: rows.length,
          rows: rows.slice(0, limit ?? 100).map((r) => ({
            id: r.id,
            title: r.title || 'Sans titre',
            ...Object.fromEntries(
              db.properties.map((p) => [p.name, displayValue(p, r.values[p.id])]),
            ),
          })),
        };
      }),
  );

  server.registerTool(
    'add_database_row',
    {
      title: 'Ajouter une ligne à une base',
      description:
        'Ajoute une ligne à une base de données. values : { "Nom de la propriété": valeur } ; ' +
        'choix par leur nom, dates au format AAAA-MM-JJ, cases à cocher true/false.',
      inputSchema: {
        database_id: z.string().uuid(),
        title: z.string().max(500),
        values: z
          .record(
            z.string(),
            z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]),
          )
          .optional(),
      },
      annotations: write,
    },
    ({ database_id, title, values }) =>
      run(async () => {
        const page = await api<Page>('GET', `/api/pages/${database_id}`);
        await rights.require(page.workspaceId, 'databases', 'write');
        const db = await api<Database>('GET', `/api/databases/${database_id}`);
        const stored: Record<string, DbValue> = {};
        for (const [name, value] of Object.entries(values ?? {})) {
          const prop = db.properties.find(
            (p) => p.name.toLowerCase() === name.trim().toLowerCase(),
          );
          if (!prop)
            throw new ApiCallError(
              `Propriété inconnue « ${name} » (propriétés : ${db.properties.map((p) => p.name).join(', ')})`,
            );
          stored[prop.id] = storedValue(prop, value);
        }
        const row = await api<DbRow>('POST', `/api/databases/${database_id}/rows`, {
          title,
          values: stored,
        });
        return { id: row.id, title: row.title };
      }),
  );

  return server;
}

/** `/api/mcp`: one MCP server per request (stateless), authenticated with an OAuth access token. */
export function mcpRoutes(ctx: AppContext): FastifyPluginAsync {
  return async (app) => {
    const challenge = (reply: FastifyReply) =>
      reply
        .code(401)
        .header('www-authenticate', `Bearer resource_metadata="${resourceMetadataUrl(ctx)}"`)
        .send({ error: { code: 'UNAUTHORIZED', message: 'Connexion requise' } });

    const handle = async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        await app.authenticate(req, reply);
      } catch {
        return challenge(reply);
      }
      const server = buildServer(
        ctx,
        apiAs(app, req.headers.authorization!, req.ip),
        connectionRights(ctx, req.auth!.sessionId),
      );
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      reply.hijack();
      reply.raw.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    };

    app.post('/', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, handle);
    // Stateless server: no event stream to resume, no session to close (still a 401 without a
    // token, which is how clients discover the authorization server).
    const notAllowed = async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        await app.authenticate(req, reply);
      } catch {
        return challenge(reply);
      }
      return reply.code(405).header('allow', 'POST').send();
    };
    app.get('/', notAllowed);
    app.delete('/', notAllowed);
  };
}
