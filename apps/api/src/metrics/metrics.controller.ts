import { Controller, Get, Header, Headers, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { timingSafeEqual } from 'node:crypto';
import { Public } from '../auth/decorators/public.decorator';
import type { EnvConfig } from '../config/env';
import { MetricsService } from './metrics.service';

@Public()
@Throttle({ default: { limit: 30, ttl: 60000 } })
@Controller()
export class MetricsController {
  constructor(
    private readonly metricsService: MetricsService,
    private readonly configService: ConfigService<EnvConfig, true>,
  ) {}

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  async getMetrics(@Headers('authorization') authHeader: string | undefined): Promise<string> {
    const nodeEnv = this.configService.get('NODE_ENV', { infer: true });
    const expectedToken = this.configService.get('METRICS_TOKEN', { infer: true });
    if (expectedToken || nodeEnv === 'production') {
      const provided = this.extractBearer(authHeader);
      if (!expectedToken || !provided || !this.constantTimeMatch(provided, expectedToken)) {
        throw new UnauthorizedException('Invalid metrics bearer token');
      }
    }

    return this.metricsService.getMetricsText();
  }

  private extractBearer(authHeader: string | undefined): string | null {
    if (!authHeader) return null;
    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || !parts[1]) {
      return null;
    }
    return parts[1];
  }

  private constantTimeMatch(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
  }
}
