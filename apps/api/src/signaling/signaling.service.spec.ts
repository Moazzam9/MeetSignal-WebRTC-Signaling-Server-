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
          status: 'OPEN',
          passcodeHash: null,
          waitingRoomEnabled: false,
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

describe('SignalingService waiting room', () => {
  function createWaitingService(waitingRoomEnabled = true) {
    const prisma = {
      room: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'room-wait',
          slug: 'wait-room',
          hostId: 'host-1',
          status: 'OPEN',
          passcodeHash: null,
          waitingRoomEnabled,
        }),
        update: jest.fn().mockImplementation(({ data }: { data: { waitingRoomEnabled: boolean } }) =>
          Promise.resolve({ waitingRoomEnabled: data.waitingRoomEnabled }),
        ),
      },
      roomMember: {
        upsert: jest.fn().mockResolvedValue({}),
      },
    };

    const service = new SignalingService(
      prisma as unknown as PrismaService,
      undefined as unknown as JwtService,
      undefined as unknown as InviteTokenService,
      { get: () => undefined } as unknown as ConfigService<EnvConfig, true>,
    );

    return { service, prisma };
  }

  const hostIdentity = {
    kind: 'user' as const,
    userId: 'host-1',
    email: 'host@example.com',
    displayName: 'Host',
  };
  const guestIdentity = {
    kind: 'guest' as const,
    roomId: 'room-wait',
    slug: 'wait-room',
    guestName: 'Guest Bob',
    jti: 'invite-jti-1',
  };
  const participantIdentity = {
    kind: 'user' as const,
    userId: 'user-2',
    email: 'p@example.com',
    displayName: 'Pat',
  };

  it('holds non-host arrivals in the waiting lobby and blocks signaling, chat, and peer lists', async () => {
    const { service } = createWaitingService(true);
    const hostJoin = await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'wait-room' });
    expect(hostJoin.admission).toBe('admitted');
    expect(hostJoin.self.role).toBe('HOST');

    const waitingJoin = await service.joinRoom('sock-guest', guestIdentity, {
      roomSlug: 'wait-room',
    });
    expect(waitingJoin.admission).toBe('waiting');
    expect(waitingJoin.peers).toHaveLength(0);
    expect(waitingJoin.chatHistory).toHaveLength(0);
    expect(waitingJoin.self.state).toBe('waiting');
    expect(service.listWaitingPeers('wait-room')).toHaveLength(1);

    expect(() => service.assertJoinedPeer('sock-guest', 'wait-room')).toThrow(
      'Active peer session not found in room',
    );
    expect(() => service.recordChatMessage('sock-guest', 'wait-room', 'hello')).toThrow(
      'Active peer session not found in room',
    );
    expect(() => service.getChatHistory('sock-guest', 'wait-room')).toThrow(
      'Active peer session not found in room',
    );

    // A waiting participant is not an admitted peer and therefore cannot admit others.
    await expect(
      service.admitPeer('sock-guest', 'wait-room', waitingJoin.self.peerId),
    ).rejects.toThrow();
  });

  it('lets the host admit or deny waiters and admit-all remaining guests', async () => {
    const { service } = createWaitingService(true);
    await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'wait-room' });
    const waiterA = await service.joinRoom('sock-a', guestIdentity, { roomSlug: 'wait-room' });
    const waiterB = await service.joinRoom('sock-b', participantIdentity, {
      roomSlug: 'wait-room',
    });

    const admitted = await service.admitPeer('sock-host', 'wait-room', waiterA.self.peerId);
    expect(admitted.admitted.admission).toBe('admitted');
    expect(admitted.admitted.self.state).toBe('connected');
    expect(admitted.admitted.peers.some((p) => p.role === 'HOST')).toBe(true);
    expect(service.listWaitingPeers('wait-room')).toHaveLength(1);
    expect(service.assertJoinedPeer('sock-a', 'wait-room').state).toBe('connected');

    const denied = service.denyPeer('sock-host', 'wait-room', waiterB.self.peerId);
    expect(denied.targetPeerId).toBe(waiterB.self.peerId);
    expect(service.listWaitingPeers('wait-room')).toHaveLength(0);
    expect(() => service.assertJoinedPeer('sock-b', 'wait-room')).toThrow();

    const waiterC = await service.joinRoom('sock-c', participantIdentity, {
      roomSlug: 'wait-room',
    });
    const waiterDIdentity = {
      kind: 'guest' as const,
      roomId: 'room-wait',
      slug: 'wait-room',
      guestName: 'Guest Dana',
      jti: 'invite-jti-2',
    };
    await service.joinRoom('sock-d', waiterDIdentity, { roomSlug: 'wait-room' });
    expect(service.listWaitingPeers('wait-room')).toHaveLength(2);

    const allAdmitted = await service.admitAll('sock-host', 'wait-room');
    expect(allAdmitted.admitted).toHaveLength(2);
    expect(service.listWaitingPeers('wait-room')).toHaveLength(0);
    expect(service.assertJoinedPeer('sock-c', 'wait-room').state).toBe('connected');
    expect(service.assertJoinedPeer('sock-d', 'wait-room').state).toBe('connected');
  });

  it('reloads waitingRoomEnabled from PostgreSQL after empty-room cleanup', async () => {
    const { service, prisma } = createWaitingService(true);
    await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'wait-room' });
    await service.setWaitingRoomEnabled('sock-host', 'wait-room', true);
    await service.leaveRoom('sock-host', 'wait-room');
    expect(service.getActiveRoomCount()).toBe(0);

    const hostJoin = await service.joinRoom('sock-host-2', hostIdentity, { roomSlug: 'wait-room' });
    expect(hostJoin.waitingRoomEnabled).toBe(true);
    expect(prisma.room.findUnique).toHaveBeenCalled();

    const waiter = await service.joinRoom('sock-guest', guestIdentity, { roomSlug: 'wait-room' });
    expect(waiter.admission).toBe('waiting');
  });

  it('rejects admit from a non-host participant after they are in the room', async () => {
    const { service } = createWaitingService(false);
    await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'wait-room' });
    await service.joinRoom('sock-pat', participantIdentity, { roomSlug: 'wait-room' });

    await service.setWaitingRoomEnabled('sock-host', 'wait-room', true);
    const waiter = await service.joinRoom('sock-guest', guestIdentity, { roomSlug: 'wait-room' });

    await expect(
      service.admitPeer('sock-pat', 'wait-room', waiter.self.peerId),
    ).rejects.toThrow('Only the host or a moderator can perform this action');
    await expect(service.admitAll('sock-pat', 'wait-room')).rejects.toThrow(
      'Only the host or a moderator can perform this action',
    );
    expect(() => service.denyPeer('sock-pat', 'wait-room', waiter.self.peerId)).toThrow(
      'Only the host or a moderator can perform this action',
    );
    await expect(service.setWaitingRoomEnabled('sock-pat', 'wait-room', false)).rejects.toThrow(
      'Only the host can change waiting room settings',
    );
  });
});
