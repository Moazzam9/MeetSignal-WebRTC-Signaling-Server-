import { type INestApplication, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import type { ServerOptions } from 'socket.io';
import type { EnvConfig } from '../config/env';

interface SocketIoServerLike {
  adapter(adapter: unknown): void;
}

type IoServer = Parameters<IoAdapter['close']>[0];

/**
 * Socket.IO adapter that uses @socket.io/redis-adapter when REDIS_URL is configured
 * and falls back to the built-in single-instance adapter otherwise.
 */
export class RedisIoAdapter extends IoAdapter {
  private readonly adapterLogger = new Logger(RedisIoAdapter.name);
  private adapterConstructor: ReturnType<typeof createAdapter> | null = null;
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;
  private readonly allowedOrigins: Set<string>;
  private readonly redisUrl: string | undefined;
  private readonly recoveryWindowMs: number;

  constructor(app: INestApplication, configService: ConfigService<EnvConfig, true>) {
    super(app);
    this.redisUrl = configService.get('REDIS_URL', { infer: true });
    this.recoveryWindowMs = Math.max(
      configService.get('SIGNALING_RECONNECT_GRACE_MS', { infer: true }),
      15000,
    );
    const corsOriginRaw = configService.get('CORS_ORIGIN', { infer: true });
    this.allowedOrigins = new Set(
      corsOriginRaw
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),
    );
  }

  async connectToRedisIfConfigured(): Promise<void> {
    if (!this.redisUrl) {
      this.adapterLogger.log(
        'REDIS_URL not configured; Socket.IO running with in-memory single-instance adapter',
      );
      return;
    }

    this.pubClient = new Redis(this.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 });
    this.subClient = this.pubClient.duplicate();

    this.pubClient.on('error', (err: Error) => {
      this.adapterLogger.warn(`Socket.IO Redis pubClient error: ${err.message}`);
    });
    this.subClient.on('error', (err: Error) => {
      this.adapterLogger.warn(`Socket.IO Redis subClient error: ${err.message}`);
    });

    await Promise.all([this.pubClient.connect(), this.subClient.connect()]);
    this.adapterConstructor = createAdapter(this.pubClient, this.subClient);
    this.adapterLogger.log('Socket.IO Redis adapter connected');
    this.adapterLogger.warn(
      'Signaling room/session state remains in-memory; run as a single API instance until distributed Redis state is implemented.',
    );
  }

  override createIOServer(port: number, options?: ServerOptions): unknown {
    const serverOptions: Partial<ServerOptions> = {
      ...options,
      cors: {
        origin: (
          origin: string | undefined,
          callback: (err: Error | null, allow?: boolean) => void,
        ) => {
          if (!origin || this.allowedOrigins.has(origin)) {
            callback(null, true);
            return;
          }
          callback(new Error('Origin not allowed by CORS'), false);
        },
        credentials: true,
      },
      maxHttpBufferSize: 64 * 1024,
      connectionStateRecovery: {
        maxDisconnectionDuration: this.recoveryWindowMs,
        skipMiddlewares: false,
      },
      pingInterval: 10000,
      pingTimeout: 5000,
    };

    const server = super.createIOServer(port, serverOptions) as SocketIoServerLike;
    if (this.adapterConstructor) {
      server.adapter(this.adapterConstructor);
    }
    return server;
  }

  override async close(server: IoServer): Promise<void> {
    await super.close(server);
    await Promise.all([
      this.pubClient?.quit().catch(() => {
        this.pubClient?.disconnect();
      }),
      this.subClient?.quit().catch(() => {
        this.subClient?.disconnect();
      }),
    ]);
    this.pubClient = null;
    this.subClient = null;
    this.adapterConstructor = null;
  }
}
