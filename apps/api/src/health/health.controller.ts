import { Controller, Get, HttpStatus, Logger, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import type { HealthResponse, ReadinessResponse } from '@meetsignal/shared';
import { Public } from '../auth/decorators/public.decorator';
import type { EnvConfig } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { CacheService } from '../cache/cache.service';

@Public()
@Controller()
export class HealthController {
  private readonly logger = new Logger(HealthController.name);
  private readonly startedAtMs = Date.now();

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly configService: ConfigService<EnvConfig, true>,
  ) {}

  @Get('health')
  getHealth(): HealthResponse {
    return {
      status: 'ok',
      service: 'api',
      version: '0.1.0',
      uptimeSeconds: Math.floor((Date.now() - this.startedAtMs) / 1000),
      timestamp: new Date().toISOString(),
    };
  }

  @Get('ready')
  async getReady(@Res({ passthrough: true }) res: Response): Promise<ReadinessResponse> {
    const timeoutMs = this.configService.get('READINESS_TIMEOUT_MS', { infer: true });

    const [database, cache] = await Promise.all([
      this.prisma.ping(timeoutMs),
      this.cache.ping(timeoutMs),
    ]);

    const ready = database.status === 'up' && cache.status !== 'down';

    if (!ready) {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
      this.logger.warn(
        { databaseStatus: database.status, cacheStatus: cache.status },
        'Readiness check failed',
      );
    }

    return {
      status: ready ? 'ready' : 'not_ready',
      service: 'api',
      timestamp: new Date().toISOString(),
      checks: {
        database,
        cache,
      },
    };
  }
}
