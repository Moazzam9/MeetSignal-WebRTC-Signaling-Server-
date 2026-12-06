import { describe, expect, it } from 'vitest';
import { isReadinessHealthy, type ReadinessResponse } from './health';

describe('isReadinessHealthy', () => {
  it('returns true when database is up and cache is in-memory', () => {
    const payload: ReadinessResponse = {
      status: 'ready',
      service: 'api',
      timestamp: new Date().toISOString(),
      checks: {
        database: { status: 'up', latencyMs: 12 },
        cache: { status: 'in-memory', mode: 'in-memory' },
      },
    };
    expect(isReadinessHealthy(payload)).toBe(true);
  });

  it('returns false when database is down', () => {
    const payload: ReadinessResponse = {
      status: 'not_ready',
      service: 'api',
      timestamp: new Date().toISOString(),
      checks: {
        database: { status: 'down', message: 'Connection refused' },
        cache: { status: 'in-memory', mode: 'in-memory' },
      },
    };
    expect(isReadinessHealthy(payload)).toBe(false);
  });
});
