import type {
  CreateJournalBody,
  JournalEntry,
  JournalList,
  LibraryRow,
  LibraryView,
} from './schemas/pages';
import type {
  AiChatMessage,
  AiConversation,
  AiConversationSummary,
  MeetingCreated,
} from './schemas/ai';
import type { StorageUsage } from './schemas/workspaces';
import type { McpPermissions } from './schemas/oauth';
import type {
  Collection,
  CreateCollectionBody,
  PageProperties,
  UpdateCollectionBody,
  UpdatePagePropertiesBody,
  CreateRowBody,
  Database,
  DbRow,
  DbValues,
  UpdateDatabaseBody,
} from './schemas/databases';
import type { AdminSettings, AdminUser, InstanceSettings, MailStatus } from './schemas/admin';
import type { Passkey, PasskeyLoginOptions } from './schemas/passkeys';
import type { SearchResult } from './schemas/search';
import type {
  AuthConfigResponse,
  AuthTokensResponse,
  DeviceInfo,
  LoginBody,
  LoginResponse,
  LoginTotpBody,
  RegisterBody,
} from './schemas/auth';
import type { ErrorResponse } from './schemas/common';
import type { OAuthAuthorizeBody, OAuthClient } from './schemas/oauth';
import type { FileInfo } from './schemas/files';
import type {
  AiAdminSettings,
  AiGenerateBody,
  AiProvider,
  AiSettings,
  AiStatus,
  AiStreamEvent,
  AiUsageReport,
} from './schemas/ai';
import type { Job } from './schemas/jobs';
import type { NotificationsResponse } from './schemas/notifications';
import type { PublicLink, PublicPage, VersionDetail, VersionSummary } from './schemas/versions';
import type {
  Backlink,
  CreatePageBody,
  InstantiateTemplateBody,
  PagePermission,
  PagePermissionRole,
  SharePageBody,
  ShareResult,
  Favorite,
  MovePageBody,
  Page,
  PageSummary,
  TrashedPage,
  UpdatePageBody,
} from './schemas/pages';
import type {
  ChangePasswordBody,
  Session,
  TotpSetupResponse,
  UpdateMeBody,
  User,
} from './schemas/users';
import type {
  CreateInviteBody,
  CreateWorkspaceBody,
  Invite,
  InvitePreview,
  Member,
  UpdateWorkspaceBody,
  Workspace,
  WorkspaceRole,
} from './schemas/workspaces';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Persists the refresh token for native clients. Web clients rely on an httpOnly cookie. */
export interface RefreshTokenStore {
  get(): Promise<string | null>;
  set(token: string | null): Promise<void>;
}

export interface ApiClientOptions {
  /** Base URL of the server, e.g. "https://notes.example.com" ("" = same origin). */
  baseUrl: string;
  device?: DeviceInfo;
  refreshTokenStore?: RefreshTokenStore;
  /** Called when the session can no longer be refreshed (logged out / revoked). */
  onUnauthenticated?: () => void;
  /**
   * The server ended the session on purpose (revoked from another device, account disabled,
   * stolen token detected): what the device kept for offline use must be erased.
   */
  onSessionRevoked?: () => void;
  onTokens?: (tokens: AuthTokensResponse) => void;
  /**
   * Supplies access tokens obtained elsewhere (e.g. the editor embedded in the mobile app asks the
   * native side). When set, the client never calls /api/auth/refresh itself.
   */
  tokenProvider?: (forceRefresh: boolean) => Promise<string | null>;
  fetch?: typeof fetch;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

interface RequestOptions {
  body?: unknown;
  auth?: boolean;
  retry?: boolean;
  /** The request outlives the page (sent while it is being closed or reloaded). */
  keepalive?: boolean;
}

export class ApiClient {
  private accessToken: string | null = null;
  private accessExpiresAt = 0;
  private refreshing: Promise<boolean> | null = null;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: ApiClientOptions) {
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /** True when the last request could not reach the server (network error). */
  offline = false;

  get baseUrl(): string {
    return this.opts.baseUrl;
  }

  setTokenProvider(provider: ApiClientOptions['tokenProvider']): void {
    this.opts.tokenProvider = provider;
  }

  setBaseUrl(baseUrl: string): void {
    this.opts.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  /** Returns a valid access token, refreshing it if needed (used by the WebSocket provider). */
  async ensureAccessToken(): Promise<string | null> {
    if (this.opts.tokenProvider) return this.opts.tokenProvider(false);
    if (this.accessToken && Date.now() < this.accessExpiresAt - 30_000) return this.accessToken;
    return (await this.refresh()) ? this.accessToken : null;
  }

  private async storeTokens(tokens: AuthTokensResponse): Promise<void> {
    this.accessToken = tokens.accessToken;
    this.accessExpiresAt = Date.now() + tokens.expiresIn * 1000;
    if (tokens.refreshToken && this.opts.refreshTokenStore) {
      await this.opts.refreshTokenStore.set(tokens.refreshToken);
    }
    this.opts.onTokens?.(tokens);
  }

  private async clearTokens(): Promise<void> {
    this.accessToken = null;
    this.accessExpiresAt = 0;
    await this.opts.refreshTokenStore?.set(null);
  }

  /** Tries to obtain a new access token from the refresh token. Concurrent calls share one request. */
  refresh(): Promise<boolean> {
    this.refreshing ??= (async () => {
      try {
        if (this.opts.tokenProvider) return (await this.opts.tokenProvider(true)) !== null;
        const stored = await this.opts.refreshTokenStore?.get();
        const res = await this.raw(
          'POST',
          '/api/auth/refresh',
          stored ? { refreshToken: stored } : {},
        );
        if (!res.ok) {
          // A refusal of the server ends the session here; an error on its side (502 of a proxy,
          // maintenance) does not, and keeps the token for the next try.
          if (res.status >= 400 && res.status < 500 && res.status !== 429) {
            await this.clearTokens();
            const code = await res
              .json()
              .then((body) => (body as ErrorResponse).error?.code)
              .catch(() => undefined);
            if (code === 'SESSION_REVOKED' || code === 'TOKEN_REUSE')
              this.opts.onSessionRevoked?.();
          }
          return false;
        }
        await this.storeTokens((await res.json()) as AuthTokensResponse);
        return true;
      } catch {
        return false;
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  private raw(
    method: Method,
    path: string,
    body?: unknown,
    token?: string | null,
    keepalive = false,
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (body !== undefined && !(body instanceof FormData))
      headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;
    return this.fetchImpl(`${this.opts.baseUrl}${path}`, {
      method,
      headers,
      credentials: 'include',
      keepalive,
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    }).then(
      (res) => {
        this.offline = false;
        return res;
      },
      (err: unknown) => {
        this.offline = true;
        throw err;
      },
    );
  }

  async request<T>(method: Method, path: string, options: RequestOptions = {}): Promise<T> {
    const { body, auth = true, retry = true, keepalive } = options;
    const token = auth ? await this.ensureAccessToken() : null;
    const res = await this.raw(method, path, body, token, keepalive);
    if (res.status === 401 && auth && retry) {
      if (await this.refresh()) return this.request<T>(method, path, { ...options, retry: false });
      this.opts.onUnauthenticated?.();
    }
    if (!res.ok) {
      let payload: ErrorResponse | null = null;
      try {
        payload = (await res.json()) as ErrorResponse;
      } catch {
        /* non-JSON error */
      }
      throw new ApiError(
        res.status,
        payload?.error.code ?? 'HTTP_ERROR',
        payload?.error.message ?? res.statusText,
        payload?.error.details,
      );
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  // ---------------------------------------------------------------- auth
  auth = {
    config: () => this.request<AuthConfigResponse>('GET', '/api/auth/config', { auth: false }),
    register: async (body: Omit<RegisterBody, 'device'>) => {
      const res = await this.request<AuthTokensResponse>('POST', '/api/auth/register', {
        auth: false,
        body: { ...body, device: this.opts.device },
      });
      await this.storeTokens(res);
      return res;
    },
    login: async (body: Omit<LoginBody, 'device'>) => {
      const res = await this.request<LoginResponse>('POST', '/api/auth/login', {
        auth: false,
        body: { ...body, device: this.opts.device },
      });
      if (!('mfaRequired' in res)) await this.storeTokens(res);
      return res;
    },
    loginTotp: async (body: LoginTotpBody) => {
      const res = await this.request<AuthTokensResponse>('POST', '/api/auth/login/totp', {
        auth: false,
        body,
      });
      await this.storeTokens(res);
      return res;
    },
    logout: async () => {
      const stored = await this.opts.refreshTokenStore?.get();
      try {
        await this.request<void>('POST', '/api/auth/logout', {
          auth: false,
          body: stored ? { refreshToken: stored } : {},
        });
      } finally {
        await this.clearTokens();
      }
    },
    oidcStartUrl: () => `${this.opts.baseUrl}/api/auth/oidc/start`,
    passkeyOptions: () =>
      this.request<PasskeyLoginOptions>('POST', '/api/auth/passkey/options', { auth: false }),
    passkeyLogin: async (challengeId: string, response: unknown) => {
      const res = await this.request<AuthTokensResponse>('POST', '/api/auth/passkey/verify', {
        auth: false,
        body: { challengeId, response, device: this.opts.device },
      });
      await this.storeTokens(res);
      return res;
    },
    forgotPassword: (email: string) =>
      this.request<void>('POST', '/api/auth/password/forgot', { auth: false, body: { email } }),
    resetPassword: (token: string, password: string) =>
      this.request<void>('POST', '/api/auth/password/reset', {
        auth: false,
        body: { token, password },
      }),
  };

  // ---------------------------------------------------------------- me
  me = {
    get: () => this.request<User>('GET', '/api/me'),
    update: (body: UpdateMeBody) => this.request<User>('PATCH', '/api/me', { body }),
    changePassword: (body: ChangePasswordBody) =>
      this.request<void>('POST', '/api/me/password', { body }),
    sessions: () => this.request<Session[]>('GET', '/api/me/sessions'),
    revokeSession: (id: string) => this.request<void>('DELETE', `/api/me/sessions/${id}`),
    mcpPermissions: (id: string) =>
      this.request<McpPermissions>('GET', `/api/me/sessions/${id}/mcp-permissions`),
    setMcpPermissions: (id: string, body: McpPermissions) =>
      this.request<McpPermissions>('PUT', `/api/me/sessions/${id}/mcp-permissions`, { body }),
    revokeOtherSessions: () => this.request<void>('DELETE', '/api/me/sessions'),
    totpSetup: (password?: string) =>
      this.request<TotpSetupResponse>('POST', '/api/me/totp/setup', { body: { password } }),
    totpEnable: (code: string) =>
      this.request<{ recoveryCodes: string[] }>('POST', '/api/me/totp/enable', { body: { code } }),
    totpDisable: (body: { code: string; password?: string }) =>
      this.request<void>('POST', '/api/me/totp/disable', { body }),
    recoveryCodesStatus: () =>
      this.request<{ remaining: number }>('GET', '/api/me/totp/recovery-codes'),
    regenerateRecoveryCodes: (code: string) =>
      this.request<{ recoveryCodes: string[] }>('POST', '/api/me/totp/recovery-codes', {
        body: { code },
      }),
    passkeys: () => this.request<Passkey[]>('GET', '/api/me/passkeys'),
    passkeyRegistrationOptions: (password?: string) =>
      this.request<Record<string, unknown>>('POST', '/api/me/passkeys/registration/options', {
        body: { password },
      }),
    registerPasskey: (response: unknown, name?: string) =>
      this.request<Passkey>('POST', '/api/me/passkeys/registration/verify', {
        body: { response, name },
      }),
    renamePasskey: (id: string, name: string) =>
      this.request<Passkey>('PATCH', `/api/me/passkeys/${id}`, { body: { name } }),
    deletePasskey: (id: string) => this.request<void>('DELETE', `/api/me/passkeys/${id}`),
  };

  // ---------------------------------------------------------------- workspaces
  workspaces = {
    list: () => this.request<Workspace[]>('GET', '/api/workspaces'),
    create: (body: CreateWorkspaceBody) =>
      this.request<Workspace>('POST', '/api/workspaces', { body }),
    get: (id: string) => this.request<Workspace>('GET', `/api/workspaces/${id}`),
    update: (id: string, body: UpdateWorkspaceBody) =>
      this.request<Workspace>('PATCH', `/api/workspaces/${id}`, { body }),
    remove: (id: string) => this.request<void>('DELETE', `/api/workspaces/${id}`),
    members: (id: string) => this.request<Member[]>('GET', `/api/workspaces/${id}/members`),
    storage: (id: string) => this.request<StorageUsage>('GET', `/api/workspaces/${id}/storage`),
    updateMember: (id: string, userId: string, role: Exclude<WorkspaceRole, 'owner'>) =>
      this.request<Member>('PATCH', `/api/workspaces/${id}/members/${userId}`, { body: { role } }),
    removeMember: (id: string, userId: string) =>
      this.request<void>('DELETE', `/api/workspaces/${id}/members/${userId}`),
    invites: (id: string) => this.request<Invite[]>('GET', `/api/workspaces/${id}/invites`),
    createInvite: (id: string, body: CreateInviteBody) =>
      this.request<Invite>('POST', `/api/workspaces/${id}/invites`, { body }),
    revokeInvite: (id: string, inviteId: string) =>
      this.request<void>('DELETE', `/api/workspaces/${id}/invites/${inviteId}`),
  };

  invites = {
    preview: (token: string) =>
      this.request<InvitePreview>('GET', `/api/invites/${token}`, { auth: false }),
    accept: (token: string) => this.request<Workspace>('POST', `/api/invites/${token}/accept`),
  };

  // ---------------------------------------------------------------- journal
  journal = {
    list: (workspaceId: string, from: string, to: string) =>
      this.request<JournalList>(
        'GET',
        `/api/workspaces/${workspaceId}/journal?from=${from}&to=${to}`,
      ),
    open: (workspaceId: string, date: string, body: CreateJournalBody) =>
      this.request<JournalEntry>('PUT', `/api/workspaces/${workspaceId}/journal/${date}`, { body }),
  };

  // ---------------------------------------------------------------- page properties, collections
  pageProperties = {
    get: (workspaceId: string) =>
      this.request<PageProperties>('GET', `/api/workspaces/${workspaceId}/page-properties`),
    put: (workspaceId: string, body: UpdatePagePropertiesBody) =>
      this.request<PageProperties>('PUT', `/api/workspaces/${workspaceId}/page-properties`, {
        body,
      }),
  };

  collections = {
    list: (workspaceId: string) =>
      this.request<Collection[]>('GET', `/api/workspaces/${workspaceId}/collections`),
    create: (workspaceId: string, body: CreateCollectionBody) =>
      this.request<Collection>('POST', `/api/workspaces/${workspaceId}/collections`, { body }),
    update: (id: string, body: UpdateCollectionBody) =>
      this.request<Collection>('PATCH', `/api/collections/${id}`, { body }),
    remove: (id: string) => this.request<void>('DELETE', `/api/collections/${id}`),
  };

  // ---------------------------------------------------------------- databases
  databases = {
    get: (id: string) => this.request<Database>('GET', `/api/databases/${id}`),
    update: (id: string, body: UpdateDatabaseBody) =>
      this.request<Database>('PATCH', `/api/databases/${id}`, { body }),
    rows: (id: string) => this.request<DbRow[]>('GET', `/api/databases/${id}/rows`),
    createRow: (id: string, body: CreateRowBody = {}) =>
      this.request<DbRow>('POST', `/api/databases/${id}/rows`, { body }),
    updateValues: (rowId: string, values: DbValues) =>
      this.request<DbRow>('PATCH', `/api/pages/${rowId}/values`, { body: { values } }),
  };

  // ---------------------------------------------------------------- pages
  pages = {
    list: (workspaceId: string) =>
      this.request<PageSummary[]>('GET', `/api/workspaces/${workspaceId}/pages`),
    create: (workspaceId: string, body: CreatePageBody) =>
      this.request<Page>('POST', `/api/workspaces/${workspaceId}/pages`, { body }),
    get: (id: string) => this.request<Page>('GET', `/api/pages/${id}`),
    update: (id: string, body: UpdatePageBody, opts: { keepalive?: boolean } = {}) =>
      this.request<Page>('PATCH', `/api/pages/${id}`, { body, ...opts }),
    move: (id: string, body: MovePageBody) =>
      this.request<Page>('POST', `/api/pages/${id}/move`, { body }),
    duplicate: (id: string) => this.request<Page>('POST', `/api/pages/${id}/duplicate`),
    trash: (id: string) => this.request<void>('DELETE', `/api/pages/${id}`),
    restore: (id: string) => this.request<Page>('POST', `/api/pages/${id}/restore`),
    destroy: (id: string) => this.request<void>('DELETE', `/api/pages/${id}/permanent`),
    trashList: (workspaceId: string) =>
      this.request<TrashedPage[]>('GET', `/api/workspaces/${workspaceId}/trash`),
    favorites: (workspaceId: string) =>
      this.request<Favorite[]>('GET', `/api/workspaces/${workspaceId}/favorites`),
    addFavorite: (id: string) => this.request<void>('PUT', `/api/pages/${id}/favorite`),
    removeFavorite: (id: string) => this.request<void>('DELETE', `/api/pages/${id}/favorite`),
    backlinks: (id: string) => this.request<Backlink[]>('GET', `/api/pages/${id}/backlinks`),
    library: (workspaceId: string, view: LibraryView, parentId?: string) =>
      this.request<LibraryRow[]>(
        'GET',
        `/api/workspaces/${workspaceId}/library?view=${view}${parentId ? `&parentId=${parentId}` : ''}`,
      ),
    visit: (id: string) => this.request<void>('POST', `/api/pages/${id}/visit`),
    versions: (id: string) => this.request<VersionSummary[]>('GET', `/api/pages/${id}/versions`),
    version: (id: string, versionId: string) =>
      this.request<VersionDetail>('GET', `/api/pages/${id}/versions/${versionId}`),
    restoreVersion: (id: string, versionId: string) =>
      this.request<void>('POST', `/api/pages/${id}/versions/${versionId}/restore`),
    publicLink: (id: string) => this.request<PublicLink>('GET', `/api/pages/${id}/public-link`),
    enablePublicLink: (id: string, includeSubpages: boolean) =>
      this.request<PublicLink>('PUT', `/api/pages/${id}/public-link`, {
        body: { includeSubpages },
      }),
    disablePublicLink: (id: string) => this.request<void>('DELETE', `/api/pages/${id}/public-link`),
    instantiate: (id: string, body: InstantiateTemplateBody = {}) =>
      this.request<Page>('POST', `/api/pages/${id}/instantiate`, { body }),
    permissions: (id: string) =>
      this.request<PagePermission[]>('GET', `/api/pages/${id}/permissions`),
    share: (id: string, body: SharePageBody) =>
      this.request<ShareResult>('POST', `/api/pages/${id}/permissions`, { body }),
    updatePermission: (id: string, userId: string, role: PagePermissionRole) =>
      this.request<void>('PATCH', `/api/pages/${id}/permissions/${userId}`, { body: { role } }),
    removePermission: (id: string, userId: string) =>
      this.request<void>('DELETE', `/api/pages/${id}/permissions/${userId}`),
    search: (workspaceId: string, q: string, limit = 20) =>
      this.request<SearchResult[]>(
        'GET',
        `/api/workspaces/${workspaceId}/search?q=${encodeURIComponent(q)}&limit=${limit}`,
      ),
  };

  // ---------------------------------------------------------------- public (no auth)
  publicPages = {
    get: (token: string, pageId?: string) =>
      this.request<PublicPage>('GET', `/api/public/${token}${pageId ? `?pageId=${pageId}` : ''}`, {
        auth: false,
      }),
    fileUrl: (token: string, fileId: string) =>
      this.request<{ url: string }>('GET', `/api/public/${token}/files/${fileId}`, { auth: false }),
  };

  /**
   * POSTs `body` and reads a Server-Sent Events response, calling `onEvent` for each `data:` JSON
   * event. Errors returned before the stream starts are thrown as ApiError.
   */
  async streamSse<E>(
    path: string,
    body: unknown,
    onEvent: (event: E) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const token = await this.ensureAccessToken();
    const res = await this.fetchImpl(`${this.opts.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      credentials: 'include',
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok || !res.body) {
      let payload: ErrorResponse | null = null;
      try {
        payload = (await res.json()) as ErrorResponse;
      } catch {
        /* not JSON */
      }
      throw new ApiError(
        res.status,
        payload?.error.code ?? 'HTTP_ERROR',
        payload?.error.message ?? res.statusText,
      );
    }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = block
          .split('\n')
          .filter((l) => l.startsWith('data: '))
          .map((l) => l.slice(6))
          .join('\n');
        if (data) onEvent(JSON.parse(data) as E);
      }
    }
  }

  // ---------------------------------------------------------------- AI
  ai = {
    status: () => this.request<AiStatus>('GET', '/api/ai/status'),
    generate: (body: AiGenerateBody, onEvent: (e: AiStreamEvent) => void, signal?: AbortSignal) =>
      this.streamSse<AiStreamEvent>('/api/ai/generate', body, onEvent, signal),
    ask: (
      workspaceId: string,
      question: string,
      onEvent: (e: AiStreamEvent) => void,
      signal?: AbortSignal,
      context: {
        history?: AiChatMessage[];
        pageId?: string;
        save?: boolean;
        conversationId?: string;
      } = {},
    ) =>
      this.streamSse<AiStreamEvent>(
        '/api/ai/ask',
        { workspaceId, question, ...context },
        onEvent,
        signal,
      ),
    conversations: (workspaceId: string) =>
      this.request<AiConversationSummary[]>(
        'GET',
        `/api/ai/conversations?workspaceId=${encodeURIComponent(workspaceId)}`,
      ),
    conversation: (id: string) =>
      this.request<AiConversation>('GET', `/api/ai/conversations/${id}`),
    renameConversation: (id: string, title: string) =>
      this.request<AiConversationSummary>('PATCH', `/api/ai/conversations/${id}`, {
        body: { title },
      }),
    deleteConversation: (id: string) => this.request<void>('DELETE', `/api/ai/conversations/${id}`),
    admin: {
      settings: () => this.request<AiAdminSettings>('GET', '/api/admin/ai'),
      saveSettings: (body: AiSettings) =>
        this.request<AiSettings>('PUT', '/api/admin/ai', { body }),
      reindex: () => this.request<void>('POST', '/api/admin/ai/reindex'),
      providers: () => this.request<AiProvider[]>('GET', '/api/admin/ai/providers'),
      createProvider: (body: {
        name: string;
        kind: 'openai' | 'anthropic';
        baseUrl?: string | null;
        apiKey?: string;
        enabled?: boolean;
      }) => this.request<AiProvider>('POST', '/api/admin/ai/providers', { body }),
      updateProvider: (
        id: string,
        body: Partial<{
          name: string;
          kind: 'openai' | 'anthropic';
          baseUrl: string | null;
          apiKey: string;
          enabled: boolean;
        }>,
      ) => this.request<AiProvider>('PATCH', `/api/admin/ai/providers/${id}`, { body }),
      deleteProvider: (id: string) => this.request<void>('DELETE', `/api/admin/ai/providers/${id}`),
      providerModels: (id: string) =>
        this.request<{ models: string[]; error?: string }>(
          'GET',
          `/api/admin/ai/providers/${id}/models`,
        ),
      test: (body: {
        providerId: string;
        model: string;
        type: 'generate' | 'embed' | 'transcribe';
      }) => this.request<{ ok: boolean; message: string }>('POST', '/api/admin/ai/test', { body }),
      usage: (month?: string) =>
        this.request<AiUsageReport>('GET', `/api/admin/ai/usage${month ? `?month=${month}` : ''}`),
    },
  };

  // ---------------------------------------------------------------- import / export jobs
  jobs = {
    importMarkdown: (
      workspaceId: string,
      files: File[],
      target: { parentId?: string | null; visibility?: 'private' | 'workspace' } = {},
    ) => {
      const form = new FormData();
      if (target.parentId) form.append('parentId', target.parentId);
      if (target.visibility) form.append('visibility', target.visibility);
      for (const file of files) form.append('files', file, file.name);
      return this.request<Job>('POST', `/api/workspaces/${workspaceId}/imports`, { body: form });
    },
    exportPage: (pageId: string, includeSubpages = true) =>
      this.request<Job>('POST', `/api/pages/${pageId}/export`, { body: { includeSubpages } }),
    exportWorkspace: (workspaceId: string) =>
      this.request<Job>('POST', `/api/workspaces/${workspaceId}/export`, { body: {} }),
    get: (id: string) => this.request<Job>('GET', `/api/jobs/${id}`),
    list: (workspaceId: string) =>
      this.request<Job[]>('GET', `/api/workspaces/${workspaceId}/jobs`),
    /** Download URL of a finished export (requires the access token: use download()). */
    download: async (id: string): Promise<Blob> => {
      const token = await this.ensureAccessToken();
      const res = await this.fetchImpl(`${this.opts.baseUrl}/api/jobs/${id}/download`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!res.ok) throw new ApiError(res.status, 'DOWNLOAD_FAILED', 'Téléchargement impossible');
      return res.blob();
    },
  };

  // ---------------------------------------------------------------- notifications
  notifications = {
    list: (workspaceId: string) =>
      this.request<NotificationsResponse>('GET', `/api/notifications?workspaceId=${workspaceId}`),
    markRead: (workspaceId: string, ids?: string[]) =>
      this.request<void>('POST', '/api/notifications/read', { body: { workspaceId, ids } }),
  };

  // ---------------------------------------------------------------- files
  files = {
    upload: (workspaceId: string, file: Blob, filename: string, pageId?: string) => {
      const form = new FormData();
      if (pageId) form.append('pageId', pageId);
      form.append('file', file, filename);
      return this.request<FileInfo>('POST', `/api/workspaces/${workspaceId}/files`, { body: form });
    },
    get: (id: string) => this.request<FileInfo>('GET', `/api/files/${id}`),
  };

  // ---------------------------------------------------------------- meetings
  meetings = {
    /** Sends a recording: the meeting page is created at once, then filled in the background. */
    create: (workspaceId: string, title: string, audio: Blob, filename: string) => {
      const form = new FormData();
      form.append('title', title);
      form.append('audio', audio, filename);
      return this.request<MeetingCreated>('POST', `/api/workspaces/${workspaceId}/meetings`, {
        body: form,
      });
    },
  };

  // ---------------------------------------------------------------- admin
  oauth = {
    client: (id: string) => this.request<OAuthClient>('GET', `/api/oauth/clients/${id}`),
    authorize: (body: OAuthAuthorizeBody) =>
      this.request<{ redirect: string }>('POST', '/api/oauth/authorize', { body }),
  };

  admin = {
    settings: () => this.request<AdminSettings>('GET', '/api/admin/settings'),
    updateSettings: (body: Partial<InstanceSettings>) =>
      this.request<AdminSettings>('PATCH', '/api/admin/settings', { body }),
    users: () => this.request<AdminUser[]>('GET', '/api/admin/users'),
    updateUser: (id: string, body: Partial<Pick<AdminUser, 'instanceRole' | 'disabled'>>) =>
      this.request<AdminUser>('PATCH', `/api/admin/users/${id}`, { body }),
    resetUserTwoFactor: (id: string) =>
      this.request<AdminUser>('POST', `/api/admin/users/${id}/reset-2fa`),
    mailStatus: () => this.request<MailStatus>('GET', '/api/admin/mail'),
    sendTestMail: (to?: string) =>
      this.request<void>('POST', '/api/admin/mail/test', { body: { to } }),
  };
}
