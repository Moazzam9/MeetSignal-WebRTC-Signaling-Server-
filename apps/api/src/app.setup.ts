import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { HttpExceptionFilter } from './common/http-exception.filter';
import type { EnvConfig } from './config/env';

/**
 * Configures global security middleware, CORS allowlist, DTO validation,
 * exception formatting, and shutdown hooks for both main bootstrap and integration tests.
 */
export function configureApp(app: INestApplication): ConfigService<EnvConfig, true> {
  const configService = app.get<ConfigService<EnvConfig, true>>(ConfigService);
  const corsOriginRaw = configService.get('CORS_ORIGIN', { infer: true });
  const allowedOrigins = new Set(
    corsOriginRaw
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  );

  app.use(helmet());
  app.use(cookieParser());

  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableShutdownHooks();

  return configService;
}
