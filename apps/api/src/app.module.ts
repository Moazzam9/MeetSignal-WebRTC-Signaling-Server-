import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ServeStaticModule } from '@nestjs/serve-static';
import { APP_GUARD } from '@nestjs/core';
import { join } from 'path';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Request } from 'express';
import { LoggerModule } from 'nestjs-pino';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { CacheModule } from './cache/cache.module';
import { extractOrCreateCorrelationId, getCorrelationId } from './common/correlation';
import { validateEnv, type EnvConfig } from './config/env';
import { HealthModule } from './health/health.module';
import { MetricsModule } from './metrics/metrics.module';
import { PrismaModule } from './prisma/prisma.module';
import { RoomsModule } from './rooms/rooms.module';
import { RtcModule } from './rtc/rtc.module';
import { SignalingModule } from './signaling/signaling.module';

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, '..', '..', 'web', 'dist'),
      exclude: [
        '/api/{*any}',
        '/auth/{*any}',
        '/rooms/{*any}',
        '/rtc/{*any}',
        '/health',
        '/ready',
        '/metrics',
      ],
    }),
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', 'apps/api/.env'],
      validate: validateEnv,
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService<EnvConfig, true>) => [
        {
          ttl: configService.get('THROTTLE_TTL_MS', { infer: true }),
          limit: configService.get('THROTTLE_LIMIT', { infer: true }),
        },
      ],
    }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService<EnvConfig, true>) => {
        const nodeEnv = configService.get('NODE_ENV', { infer: true });
        const level = configService.get('LOG_LEVEL', { infer: true });

        return {
          pinoHttp: {
            level,
            genReqId: (req) => extractOrCreateCorrelationId(req as Request),
            customProps: () => {
              const correlationId = getCorrelationId();
              return correlationId ? { correlationId } : {};
            },
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                'res.headers["set-cookie"]',
                'req.body.password',
                'req.body.passcode',
                'req.body.inviteToken',
              ],
              remove: true,
            },
            ...(nodeEnv === 'development'
              ? {
                  transport: {
                    target: 'pino-pretty',
                    options: {
                      colorize: true,
                      singleLine: true,
                    },
                  },
                }
              : {}),
          },
        };
      },
    }),
    PrismaModule,
    CacheModule,
    MetricsModule,
    AuthModule,
    RoomsModule,
    RtcModule,
    SignalingModule,
    HealthModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
  ],
})
export class AppModule {}
