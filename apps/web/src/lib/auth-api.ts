import type { AuthTokenResponse, DemoConfigResponse, UserSummary } from '@meetsignal/shared';
import { apiRequest } from './api-client';

export function registerUser(input: {
  email: string;
  displayName: string;
  password: string;
}): Promise<AuthTokenResponse> {
  return apiRequest<AuthTokenResponse>('/auth/register', {
    method: 'POST',
    body: input,
  });
}

export function loginUser(input: { email: string; password: string }): Promise<AuthTokenResponse> {
  return apiRequest<AuthTokenResponse>('/auth/login', {
    method: 'POST',
    body: input,
  });
}

export function refreshSession(): Promise<AuthTokenResponse> {
  return apiRequest<AuthTokenResponse>('/auth/refresh', {
    method: 'POST',
  });
}

export function logoutSession(): Promise<void> {
  return apiRequest<undefined>('/auth/logout', {
    method: 'POST',
  });
}

export function logoutAllSessions(accessToken: string): Promise<void> {
  return apiRequest<undefined>('/auth/logout-all', {
    method: 'POST',
    accessToken,
  });
}

export function fetchCurrentUser(accessToken: string): Promise<UserSummary> {
  return apiRequest<UserSummary>('/auth/me', {
    method: 'GET',
    accessToken,
  });
}

export function fetchDemoConfig(): Promise<DemoConfigResponse> {
  return apiRequest<DemoConfigResponse>('/auth/demo-config', {
    method: 'GET',
  });
}
