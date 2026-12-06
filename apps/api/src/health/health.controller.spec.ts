import { type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { HealthResponse, ReadinessResponse } from '@meetsignal/shared';
import { CacheModule } from '../cache/cache.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { HealthModule } from './health.module';

describe('HealthController', () => {
  let app: INestApplication | undefined;
  let mockPrisma: { ping: jest.Mock };

  beforeEach(async () => {
    mockPrisma = {
      ping: jest.fn(),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              NODE_ENV: 'test',
              PORT: 3001,
              LOG_LEVEL: 'error',
              CORS_ORIGIN: 'http://localhost:5173',
              DATABASE_URL: 'postgresql://user:pass@localhost:5432/meetsignal',
              REDIS_URL: undefined,
              READINESS_TIMEOUT_MS: 5000,
              JWT_ACCESS_SECRET: 'test-jwt-access-secret-minimum-32-chars!!',
              JWT_ACCESS_TTL_SECONDS: 900,
              REFRESH_TOKEN_TTL_DAYS: 7,
              INVITE_SIGNING_SECRET: 'test-invite-signing-secret-min-32-chars!!',
              COOKIE_SECURE: false,
              THROTTLE_TTL_MS: 60000,
              THROTTLE_LIMIT: 60,
            }),
          ],
        }),
        PrismaModule,
        CacheModule,
        HealthModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(mockPrisma)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  it('GET /health returns 200 ok', async () => {
    if (!app) throw new Error('App not initialized');
    const httpServer = app.getHttpServer() as Parameters<typeof request>[0];
    const res = await request(httpServer).get('/health').expect(200);
    const body = res.body as HealthResponse;
    expect(body.status).toBe('ok');
    expect(body.service).toBe('api');
    expect(typeof body.uptimeSeconds).toBe('number');
  });

  it('GET /ready returns 200 when database is up', async () => {
    if (!app) throw new Error('App not initialized');
    mockPrisma.ping.mockResolvedValue({ status: 'up', latencyMs: 8 });
    const httpServer = app.getHttpServer() as Parameters<typeof request>[0];
    const res = await request(httpServer).get('/ready').expect(200);
    const body = res.body as ReadinessResponse;
    expect(body.status).toBe('ready');
    expect(body.checks.database.status).toBe('up');
    expect(body.checks.cache.status).toBe('in-memory');
  });

  it('GET /ready returns 503 when database is down', async () => {
    if (!app) throw new Error('App not initialized');
    mockPrisma.ping.mockResolvedValue({
      status: 'down',
      latencyMs: 15,
      message: 'Connection refused',
    });
    const httpServer = app.getHttpServer() as Parameters<typeof request>[0];
    const res = await request(httpServer).get('/ready').expect(503);
    const body = res.body as ReadinessResponse;
    expect(body.status).toBe('not_ready');
    expect(body.checks.database.status).toBe('down');
  });
});
