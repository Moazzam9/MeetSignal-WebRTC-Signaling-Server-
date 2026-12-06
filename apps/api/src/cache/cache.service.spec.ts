import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env';
import { CacheService } from './cache.service';

describe('CacheService (in-memory fallback)', () => {
  let service: CacheService;

  beforeEach(() => {
    const mockConfig = {
      get: (key: keyof EnvConfig) => {
        if (key === 'REDIS_URL') return undefined;
        if (key === 'READINESS_TIMEOUT_MS') return 2000;
        return undefined;
      },
    } as unknown as ConfigService<EnvConfig, true>;

    service = new CacheService(mockConfig);
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  it('uses in-memory mode when REDIS_URL is unset', async () => {
    expect(service.mode).toBe('in-memory');
    const ping = await service.ping(500);
    expect(ping).toEqual({
      status: 'in-memory',
      mode: 'in-memory',
      latencyMs: 0,
    });
  });

  it('stores, reads, and deletes values in memory', async () => {
    await service.set('room:abc', 'active');
    expect(await service.get('room:abc')).toBe('active');
    await service.del('room:abc');
    expect(await service.get('room:abc')).toBeNull();
  });

  it('expires entries after ttlSeconds', async () => {
    jest.useFakeTimers();
    try {
      await service.set('ephemeral', '1', 5);
      expect(await service.get('ephemeral')).toBe('1');
      jest.advanceTimersByTime(6000);
      expect(await service.get('ephemeral')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
