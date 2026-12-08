import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { correlationMiddleware } from './common/correlation';
import { HttpExceptionFilter } from './common/http-exception.filter';
import type { EnvConfig } from './config/env';
import { MetricsService } from './metrics/metrics.service';

/**
 * Configures global security middleware, payload size limits, correlation IDs,
 * CORS allowlist, DTO validation, exception formatting, HTTP metrics, and shutdown hooks.
 */
export function configureApp(app: INestApplication): ConfigService<EnvConfig, true> {
  const configService = app.get<ConfigService<EnvConfig, true>>(ConfigService);
  let metricsService: MetricsService | null = null;
  try {
    metricsService = app.get(MetricsService, { strict: false });
  } catch {
    metricsService = null;
  }
  const corsOriginRaw = configService.get('CORS_ORIGIN', { infer: true });
  const allowedOrigins = new Set(
    corsOriginRaw
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  );

  app.use(correlationMiddleware);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          connectSrc: ["'self'", 'wss:', 'ws:'],
          scriptSrc: ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'"],
          workerSrc: ["'self'", 'blob:'],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:'],
          mediaSrc: ["'self'", 'blob:'],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
        },
      },
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(express.json({ limit: '32kb' }));
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));
  app.use(cookieParser());

  app.use((req: Request, res: Response, next: NextFunction) => {
    const startNs = process.hrtime.bigint();
    res.on('finish', () => {
      const durationSec = Number(process.hrtime.bigint() - startNs) / 1_000_000_000;
      const routeObj = req.route as { path?: unknown } | undefined;
      const routePath =
        typeof routeObj?.path === 'string'
          ? `${req.baseUrl}${routeObj.path}`
          : req.path.replace(/\/[a-zA-Z0-9_-]{8,}(?=\/|$)/g, '/:id');
      metricsService?.observeHttpRequest(req.method, routePath, res.statusCode, durationSec);
    });
    next();
  });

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
