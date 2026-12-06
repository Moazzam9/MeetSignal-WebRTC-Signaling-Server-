import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';

async function bootstrap(): Promise<void> {
  // NestFactory.create types options against class NestApplicationContextOptions
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = app.get(Logger);
  app.useLogger(logger);

  const configService = configureApp(app);
  const port = configService.get('PORT', { infer: true });

  await app.listen(port);
  logger.log(`MeetSignal API listening on port ${String(port)}`, 'Bootstrap');
}

void bootstrap();
