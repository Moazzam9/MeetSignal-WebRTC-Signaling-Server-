import type { HealthResponse, ReadinessResponse } from '@meetsignal/shared';

export interface PlatformTelemetrySnapshot {
  health: HealthResponse | null;
  readiness: ReadinessResponse | null;
  readinessHttpStatus: number | null;
  error: string | null;
  fetchedAt: string;
}

export async function fetchPlatformTelemetry(
  apiBaseUrl: string,
  signal?: AbortSignal,
): Promise<PlatformTelemetrySnapshot> {
  const fetchedAt = new Date().toISOString();

  try {
    const requestInit: RequestInit | undefined = signal ? { signal } : undefined;
    const [healthRes, readyRes] = await Promise.all([
      fetch(`${apiBaseUrl}/health`, requestInit),
      fetch(`${apiBaseUrl}/ready`, requestInit),
    ]);

    const health = healthRes.ok ? ((await healthRes.json()) as HealthResponse) : null;
    let readiness: ReadinessResponse | null = null;
    try {
      readiness = (await readyRes.json()) as ReadinessResponse;
    } catch {
      readiness = null;
    }

    return {
      health,
      readiness,
      readinessHttpStatus: readyRes.status,
      error: healthRes.ok ? null : `Liveness probe returned HTTP ${String(healthRes.status)}`,
      fetchedAt,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unable to reach MeetSignal API';
    return {
      health: null,
      readiness: null,
      readinessHttpStatus: null,
      error: message,
      fetchedAt,
    };
  }
}
