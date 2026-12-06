import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import type { CacheBackendMode, DependencyStatus } from '@meetsignal/shared';
import type { EnvConfig } from '../config/env';

interface MemoryEntry {
  value: string;
  expiresAt: number | null;
}

export type CachePingResult = DependencyStatus & {
  mode: CacheBackendMode;
};

@Injectable()
export class CacheService implements OnModuleDestroy {
  private readonly logger = new Logger(CacheService.name);
  private readonly redis: Redis | null;
  private readonly memoryStore = new Map<string, MemoryEntry>();
  readonly mode: CacheBackendMode;

  constructor(private readonly configService: ConfigService<EnvConfig, true>) {
    const redisUrl = this.configService.get('REDIS_URL', { infer: true });

    if (redisUrl) {
      this.mode = 'redis';
      this.redis = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableReadyCheck: true,
        connectTimeout: this.configService.get('READINESS_TIMEOUT_MS', { infer: true }),
      });

      this.redis.on('error', (err: Error) => {
        this.logger.warn(`Redis client error: ${err.message}`);
      });
    } else {
      this.mode = 'in-memory';
      this.redis = null;
      this.logger.log('REDIS_URL not configured; using single-instance in-memory store fallback');
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => {
        this.redis?.disconnect();
      });
    }
    this.memoryStore.clear();
  }

  async get(key: string): Promise<string | null> {
    if (this.redis) {
      return this.redis.get(key);
    }

    const entry = this.memoryStore.get(key);
    if (!entry) {
      return null;
    }
    if (entry.expiresAt !== null && Date.now() > entry.expiresAt) {
      this.memoryStore.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (this.redis) {
      if (ttlSeconds !== undefined) {
        await this.redis.set(key, value, 'EX', ttlSeconds);
      } else {
        await this.redis.set(key, value);
      }
      return;
    }

    const expiresAt = ttlSeconds !== undefined ? Date.now() + ttlSeconds * 1000 : null;
    this.memoryStore.set(key, { value, expiresAt });
  }

  async del(key: string): Promise<void> {
    if (this.redis) {
      await this.redis.del(key);
      return;
    }
    this.memoryStore.delete(key);
  }

  async ping(timeoutMs: number): Promise<CachePingResult> {
    if (!this.redis) {
      return {
        status: 'in-memory',
        mode: 'in-memory',
        latencyMs: 0,
      };
    }

    const startedAt = performance.now();
    let timer: NodeJS.Timeout | undefined;

    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect();
      }

      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Redis PING timed out after ${String(timeoutMs)}ms`));
        }, timeoutMs);
      });

      await Promise.race([this.redis.ping(), timeoutPromise]);

      return {
        status: 'up',
        mode: 'redis',
        latencyMs: Math.round(performance.now() - startedAt),
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Redis ping failed';
      return {
        status: 'down',
        mode: 'redis',
        latencyMs: Math.round(performance.now() - startedAt),
        message,
      };
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
