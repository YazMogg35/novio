// Session state: server, authenticated user, offline cache. The refresh token lives in the secure
// store; access tokens (15 min) only in memory.
import NetInfo from '@react-native-community/netinfo';
import Constants from 'expo-constants';
import { ApiClient, ApiError, type LoginResponse, type User } from '@novio/shared';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Platform } from 'react-native';
import { OfflineCache, loadSettings, refreshTokenStore, saveSettings } from './storage';

type Status = 'loading' | 'needs-server' | 'anonymous' | 'authenticated';

interface SessionState {
  status: Status;
  serverUrl: string | null;
  user: User | null;
  api: ApiClient | null;
  cache: OfflineCache | null;
  online: boolean;
  setServer: (url: string | null) => void;
  login: (email: string, password: string) => Promise<LoginResponse>;
  loginTotp: (mfaToken: string, code: string) => Promise<void>;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionState | null>(null);

function createApi(serverUrl: string, onUnauthenticated: () => void, onSessionRevoked: () => void) {
  return new ApiClient({
    baseUrl: serverUrl,
    device: {
      name: Constants.deviceName ?? (Platform.OS === 'ios' ? 'iPhone' : 'Android'),
      type: Platform.OS === 'ios' ? 'ios' : 'android',
    },
    refreshTokenStore: refreshTokenStore(serverUrl),
    onUnauthenticated,
    onSessionRevoked,
  });
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [serverUrl, setServerUrl] = useState<string | null>(() => loadSettings().serverUrl);
  const [status, setStatus] = useState<Status>(serverUrl ? 'loading' : 'needs-server');
  const [user, setUser] = useState<User | null>(null);
  const [online, setOnline] = useState(true);

  useEffect(
    () =>
      NetInfo.addEventListener((s) =>
        setOnline(s.isConnected !== false && s.isInternetReachable !== false),
      ),
    [],
  );

  const cache = useMemo(() => (serverUrl ? new OfflineCache(serverUrl) : null), [serverUrl]);
  const api = useMemo(
    () =>
      serverUrl
        ? createApi(
            serverUrl,
            () => {
              setUser(null);
              setStatus('anonymous');
            },
            // Session revoked from elsewhere (lost phone): the offline copy goes with it.
            () => cache?.clear(),
          )
        : null,
    [serverUrl, cache],
  );

  const signedIn = useCallback(
    (u: User) => {
      // Another account on the same server: the previous person's offline copy is not theirs.
      const previous = cache?.user.get();
      if (previous && previous.id !== u.id) cache?.clear();
      cache?.user.set(u);
      setUser(u);
      setStatus('authenticated');
    },
    [cache],
  );

  // Restore the session at launch (or after changing server).
  useEffect(() => {
    if (!api || !cache) return;
    let cancelled = false;
    (async () => {
      const stored = await refreshTokenStore(api.baseUrl).get();
      if (!stored) return !cancelled && setStatus('anonymous');
      if (await api.refresh()) {
        const me = await api.me.get().catch(() => null);
        if (!cancelled && me) return signedIn(me);
      }
      // Server unreachable but a session exists: open with the cached profile.
      const cached = cache.user.get();
      if (!cancelled) {
        if (api.offline && cached) {
          setUser(cached);
          setStatus('authenticated');
        } else setStatus('anonymous');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, cache, signedIn]);

  // Back online after starting offline: check that the session is still valid.
  useEffect(() => {
    if (online && api && status === 'authenticated' && api.offline) {
      void api.me.get().then(signedIn, () => {});
    }
  }, [online, api, status, signedIn]);

  const value = useMemo<SessionState>(
    () => ({
      status,
      serverUrl,
      user,
      api,
      cache,
      online,
      setServer: (url) => {
        saveSettings({ serverUrl: url, lastWorkspaceId: null });
        setServerUrl(url);
        setUser(null);
        setStatus(url ? 'anonymous' : 'needs-server');
      },
      login: async (email, password) => {
        if (!api) throw new Error('no server');
        const res = await api.auth.login({ email, password });
        if (!('mfaRequired' in res)) signedIn(res.user);
        return res;
      },
      loginTotp: async (mfaToken, code) => {
        if (!api) throw new Error('no server');
        const res = await api.auth.loginTotp({ mfaToken, code });
        signedIn(res.user);
      },
      logout: async () => {
        await api?.auth.logout().catch(() => {});
        cache?.clear();
        setUser(null);
        setStatus('anonymous');
      },
    }),
    [status, serverUrl, user, api, cache, online, signedIn],
  );

  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useSession(): SessionState {
  const ctx = use(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}

/** Authenticated session (screens behind the login). */
export function useAuthed() {
  const s = useSession();
  if (!s.api || !s.cache || !s.user || !s.serverUrl) throw new Error('not authenticated');
  return { ...s, api: s.api, cache: s.cache, user: s.user, serverUrl: s.serverUrl };
}

export function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message;
  return fallback;
}
