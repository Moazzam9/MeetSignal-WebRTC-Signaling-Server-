import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import type { DependencyStatus } from '@meetsignal/shared';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      this.logger.log('Connected to PostgreSQL via Prisma');
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Initial PostgreSQL connection failed (${message}); readiness probe will report not_ready until available.`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Executes a real SELECT 1 query with a bounded timeout for /ready checks.
   */
  async ping(timeoutMs: number): Promise<DependencyStatus> {
    const startedAt = performance.now();
    let timer: NodeJS.Timeout | undefined;

    try {
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`PostgreSQL readiness query timed out after ${String(timeoutMs)}ms`));
        }, timeoutMs);
      });

      await Promise.race([this.$queryRaw`SELECT 1`, timeoutPromise]);

      return {
        status: 'up',
        latencyMs: Math.round(performance.now() - startedAt),
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Database ping failed';
      return {
        status: 'down',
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
