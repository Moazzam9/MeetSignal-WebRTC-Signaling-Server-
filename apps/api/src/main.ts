import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { RedisIoAdapter } from './signaling/redis-io.adapter';

async function bootstrap(): Promise<void> {
  // NestFactory.create types options against class NestApplicationContextOptions
  // Disable built-in bodyParser so configureApp enforces strict 32KB JSON payload bounds
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = await NestFactory.create(AppModule, { bufferLogs: true, bodyParser: false });
  const logger = app.get(Logger);
  app.useLogger(logger);

  const configService = configureApp(app);
  const redisIoAdapter = new RedisIoAdapter(app, configService);
  await redisIoAdapter.connectToRedisIfConfigured();
  app.useWebSocketAdapter(redisIoAdapter);

  const port = configService.get('PORT', { infer: true });
  await app.listen(port);
  logger.log(`MeetSignal API listening on port ${String(port)}`, 'Bootstrap');
}

void bootstrap();
