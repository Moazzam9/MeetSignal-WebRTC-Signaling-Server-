import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { UserSummary } from '@meetsignal/shared';
import { ApiClientError } from '../lib/api-client';
import {
  loginUser,
  logoutAllSessions,
  logoutSession,
  refreshSession,
  registerUser,
} from '../lib/auth-api';
import { AuthContext } from './use-auth';

const SESSION_HINT_KEY = 'meetsignal-has-session';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserSummary | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isInitializing, setIsInitializing] = useState<boolean>(true);
  const refreshPromiseRef = useRef<Promise<string | null> | null>(null);

  const performSilentRefresh = useCallback(async (): Promise<string | null> => {
    if (refreshPromiseRef.current) {
      return refreshPromiseRef.current;
    }

    const promise = (async () => {
      try {
        const session = await refreshSession();
        setUser(session.user);
        setAccessToken(session.accessToken);
        window.localStorage.setItem(SESSION_HINT_KEY, '1');
        return session.accessToken;
      } catch {
        setUser(null);
        setAccessToken(null);
        window.localStorage.removeItem(SESSION_HINT_KEY);
        return null;
      } finally {
        refreshPromiseRef.current = null;
      }
    })();

    refreshPromiseRef.current = promise;
    return promise;
  }, []);

  useEffect(() => {
    void (async () => {
      if (window.localStorage.getItem(SESSION_HINT_KEY) === '1') {
        await performSilentRefresh();
      }
      setIsInitializing(false);
    })();
  }, [performSilentRefresh]);

  const login = useCallback(async (input: { email: string; password: string }) => {
    const session = await loginUser(input);
    setUser(session.user);
    setAccessToken(session.accessToken);
    window.localStorage.setItem(SESSION_HINT_KEY, '1');
  }, []);

  const register = useCallback(
    async (input: { email: string; displayName: string; password: string }) => {
      const session = await registerUser(input);
      setUser(session.user);
      setAccessToken(session.accessToken);
      window.localStorage.setItem(SESSION_HINT_KEY, '1');
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      await logoutSession();
    } finally {
      window.localStorage.removeItem(SESSION_HINT_KEY);
      setUser(null);
      setAccessToken(null);
    }
  }, []);

  const logoutAll = useCallback(async () => {
    try {
      if (accessToken) {
        await logoutAllSessions(accessToken);
      } else {
        await logoutSession();
      }
    } finally {
      window.localStorage.removeItem(SESSION_HINT_KEY);
      setUser(null);
      setAccessToken(null);
    }
  }, [accessToken]);

  const withFreshToken = useCallback(
    async <T,>(fn: (token: string) => Promise<T>): Promise<T> => {
      const current = accessToken ?? (await performSilentRefresh());
      if (!current) {
        throw new ApiClientError(401, 'Session expired. Please sign in again.');
      }
      try {
        return await fn(current);
      } catch (err: unknown) {
        if (err instanceof ApiClientError && err.statusCode === 401) {
          const refreshed = await performSilentRefresh();
          if (refreshed) {
            return fn(refreshed);
          }
        }
        throw err;
      }
    },
    [accessToken, performSilentRefresh],
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        accessToken,
        isInitializing,
        login,
        register,
        logout,
        logoutAll,
        withFreshToken,
        refreshAccessToken: performSilentRefresh,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
