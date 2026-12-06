export type DependencyState = 'up' | 'down' | 'in-memory';

export type CacheBackendMode = 'redis' | 'in-memory';

export interface DependencyStatus {
  status: DependencyState;
  latencyMs?: number;
  message?: string;
}

export interface HealthResponse {
  status: 'ok';
  service: string;
  version: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface ReadinessResponse {
  status: 'ready' | 'not_ready';
  service: string;
  timestamp: string;
  checks: {
    database: DependencyStatus;
    cache: DependencyStatus & {
      mode: CacheBackendMode;
    };
  };
}

export interface ApiErrorResponse {
  statusCode: number;
  error: string;
  message: string;
  requestId?: string;
  timestamp: string;
  path: string;
}

export function isReadinessHealthy(payload: ReadinessResponse): boolean {
  const dbOk = payload.checks.database.status === 'up';
  const cacheOk =
    payload.checks.cache.status === 'up' || payload.checks.cache.status === 'in-memory';
  return payload.status === 'ready' && dbOk && cacheOk;
}
