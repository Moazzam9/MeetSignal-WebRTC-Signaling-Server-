import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { InviteTokenService } from '../auth/invite-token.service';
import type { EnvConfig } from '../config/env';
import type { PrismaService } from '../prisma/prisma.service';
import { SignalingService } from './signaling.service';

describe('SignalingService boot warning (P0-1)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function createService(redisUrl?: string): SignalingService {
    const configService = {
      get: (key: keyof EnvConfig) => {
        if (key === 'REDIS_URL') return redisUrl;
        return undefined;
      },
    } as unknown as ConfigService<EnvConfig, true>;

    return new SignalingService(
      undefined as unknown as PrismaService,
      undefined as unknown as JwtService,
      undefined as unknown as InviteTokenService,
      configService,
    );
  }

  it('logs a single-instance warning at boot when REDIS_URL is configured', () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = createService('rediss://default:secret@example.upstash.io:6379');

    (service as unknown as { onModuleInit: () => void }).onModuleInit();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/single API instance|single-instance/i),
    );
  });

  it('does not log the REDIS_URL warning when REDIS_URL is unset', () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = createService(undefined);

    (service as unknown as { onModuleInit: () => void }).onModuleInit();

    expect(warnSpy).not.toHaveBeenCalled();
  });
});
