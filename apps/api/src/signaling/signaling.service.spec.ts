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

  it('caps room chat history at ROOM_CHAT_HISTORY_LIMIT (50) and authorizes joined peers only', async () => {
    const prisma = {
      room: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'room-1',
          slug: 'chat-cap-room',
          hostId: 'user-1',
          status: 'ACTIVE',
          passcodeHash: null,
        }),
      },
      roomMember: {
        upsert: jest.fn().mockResolvedValue({}),
      },
    } as unknown as PrismaService;

    const service = new SignalingService(
      prisma,
      undefined as unknown as JwtService,
      undefined as unknown as InviteTokenService,
      { get: () => undefined } as unknown as ConfigService<EnvConfig, true>,
    );

    await service.joinRoom(
      'sock-1',
      { kind: 'user', userId: 'user-1', email: 'a@b.com', displayName: 'Host' },
      { roomSlug: 'chat-cap-room' },
    );

    expect(() => service.getChatHistory('sock-outsider', 'chat-cap-room')).toThrow(
      'You must join this room before signaling',
    );

    for (let i = 1; i <= 55; i += 1) {
      service.recordChatMessage('sock-1', 'chat-cap-room', `msg-${String(i)}`, `id-${String(i)}`);
    }

    const history = service.getChatHistory('sock-1', 'chat-cap-room');
    expect(history).toHaveLength(50);
    expect(history[0]?.id).toBe('id-6');
    expect(history[49]?.id).toBe('id-55');
  });
});
