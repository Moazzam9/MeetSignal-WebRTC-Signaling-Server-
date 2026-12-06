import { createContext, useContext } from 'react';
import type { UserSummary } from '@meetsignal/shared';

export interface AuthContextValue {
  user: UserSummary | null;
  accessToken: string | null;
  isInitializing: boolean;
  login: (input: { email: string; password: string }) => Promise<void>;
  register: (input: { email: string; displayName: string; password: string }) => Promise<void>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  withFreshToken: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  refreshAccessToken: () => Promise<string | null>;
}

export const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
