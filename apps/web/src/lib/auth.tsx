import { useQueryClient } from '@tanstack/react-query';
import type { LoginResponse, User } from '@novio/shared';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import i18n from '@/i18n';
import { api, setUnauthenticatedHandler } from './api';
import { loginWithPasskey } from './passkeys';
import { clearOfflineData } from './pwa';
import { useTheme } from './theme';

interface AuthState {
  status: 'loading' | 'authenticated' | 'anonymous';
  user: User | null;
  login: (email: string, password: string) => Promise<LoginResponse>;
  loginTotp: (mfaToken: string, code: string) => Promise<void>;
  register: (body: {
    email: string;
    name: string;
    password: string;
    inviteToken?: string;
  }) => Promise<void>;
  loginPasskey: () => Promise<void>;
  logout: () => Promise<void>;
  setUser: (user: User) => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthState['status']>('loading');
  const [user, setUserState] = useState<User | null>(null);
  const queryClient = useQueryClient();
  const { setPreference } = useTheme();

  const setUser = useCallback(
    (u: User) => {
      setUserState(u);
      setStatus('authenticated');
      void i18n.changeLanguage(u.locale);
      setPreference(u.theme);
    },
    [setPreference],
  );

  const reset = useCallback(() => {
    setUserState(null);
    setStatus('anonymous');
    queryClient.clear();
    void clearOfflineData();
  }, [queryClient]);

  useEffect(() => {
    setUnauthenticatedHandler(reset);
    let cancelled = false;
    (async () => {
      if (await api.refresh()) {
        const me = await api.me.get().catch(() => null);
        if (!cancelled && me) return setUser(me);
      } else if (api.offline) {
        // Server unreachable: open the app with the profile kept by the service worker. Requests
        // authenticate again (refresh cookie) once the connection is back.
        const me = await api.me.get().catch(() => null);
        if (!cancelled && me) return setUser(me);
      }
      if (!cancelled) setStatus('anonymous');
    })();
    return () => {
      cancelled = true;
    };
  }, [reset, setUser]);

  const value = useMemo<AuthState>(
    () => ({
      status,
      user,
      setUser,
      login: async (email, password) => {
        const res = await api.auth.login({ email, password });
        if (!('mfaRequired' in res)) setUser(res.user);
        return res;
      },
      loginTotp: async (mfaToken, code) => {
        const res = await api.auth.loginTotp({ mfaToken, code });
        setUser(res.user);
      },
      loginPasskey: async () => {
        const res = await loginWithPasskey();
        setUser(res.user);
      },
      register: async (body) => {
        const res = await api.auth.register(body);
        setUser(res.user);
      },
      logout: async () => {
        await api.auth.logout().catch(() => {});
        reset();
      },
    }),
    [status, user, setUser, reset],
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthState {
  const ctx = use(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** Fixed session: the editor embedded in the mobile app, whose native side owns authentication. */
export function StaticAuthProvider({ user, children }: { user: User; children: ReactNode }) {
  const value = useMemo<AuthState>(() => {
    const unsupported = () => Promise.reject(new Error('unsupported'));
    return {
      status: 'authenticated',
      user,
      setUser: () => {},
      login: unsupported,
      loginTotp: unsupported,
      register: unsupported,
      loginPasskey: unsupported,
      logout: unsupported,
    };
  }, [user]);
  return <AuthContext value={value}>{children}</AuthContext>;
}
