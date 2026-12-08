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
          expiresAt: null,
        }),
      },
      roomMember: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
      roomBlock: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockResolvedValue({}),
      },
      roomInvite: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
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
          expiresAt: null,
        }),
        update: jest
          .fn()
          .mockImplementation(({ data }: { data: { waitingRoomEnabled: boolean } }) =>
            Promise.resolve({ waitingRoomEnabled: data.waitingRoomEnabled }),
          ),
      },
      roomMember: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
      roomBlock: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockResolvedValue({}),
      },
      roomInvite: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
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

    await service.joinRoom('sock-c', participantIdentity, {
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
    service.leaveRoom('sock-host', 'wait-room');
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

    await expect(service.admitPeer('sock-pat', 'wait-room', waiter.self.peerId)).rejects.toThrow(
      'Only the host or a moderator can perform this action',
    );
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

describe('SignalingService moderator role', () => {
  function createModeratorService(waitingRoomEnabled = false) {
    const state = { waitingRoomEnabled };
    const prisma = {
      room: {
        findUnique: jest.fn().mockImplementation(() =>
          Promise.resolve({
            id: 'room-mod',
            slug: 'mod-room',
            hostId: 'host-1',
            status: 'OPEN',
            passcodeHash: null,
            waitingRoomEnabled: state.waitingRoomEnabled,
            expiresAt: null,
          }),
        ),
        update: jest
          .fn()
          .mockImplementation(({ data }: { data: { waitingRoomEnabled: boolean } }) => {
            state.waitingRoomEnabled = data.waitingRoomEnabled;
            return Promise.resolve({ waitingRoomEnabled: state.waitingRoomEnabled });
          }),
      },
      roomMember: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
      roomBlock: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockResolvedValue({}),
      },
      roomInvite: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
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
  const modAIdentity = {
    kind: 'user' as const,
    userId: 'user-mod-a',
    email: 'mod-a@example.com',
    displayName: 'Mod A',
  };
  const modBIdentity = {
    kind: 'user' as const,
    userId: 'user-mod-b',
    email: 'mod-b@example.com',
    displayName: 'Mod B',
  };
  const participantIdentity = {
    kind: 'user' as const,
    userId: 'user-pat',
    email: 'pat@example.com',
    displayName: 'Pat',
  };
  const guestIdentity = {
    kind: 'guest' as const,
    roomId: 'room-mod',
    slug: 'mod-room',
    guestName: 'Guest Bob',
    jti: 'invite-jti-mod',
  };

  it('lets the host promote a participant to moderator, who can then admit a waiter and remove a participant', async () => {
    const { service } = createModeratorService();
    await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'mod-room' });
    const modJoin = await service.joinRoom('sock-mod', modAIdentity, { roomSlug: 'mod-room' });
    const patJoin = await service.joinRoom('sock-pat', participantIdentity, {
      roomSlug: 'mod-room',
    });

    const promoted = await service.setParticipantRole(
      'sock-host',
      'mod-room',
      modJoin.self.peerId,
      'MODERATOR',
    );
    expect(promoted.role).toBe('MODERATOR');
    expect(service.assertJoinedPeer('sock-mod', 'mod-room').role).toBe('MODERATOR');

    await service.setWaitingRoomEnabled('sock-host', 'mod-room', true);
    const waiter = await service.joinRoom('sock-guest', guestIdentity, { roomSlug: 'mod-room' });
    expect(waiter.admission).toBe('waiting');

    const admitted = await service.admitPeer('sock-mod', 'mod-room', waiter.self.peerId);
    expect(admitted.admitted.admission).toBe('admitted');
    expect(service.assertJoinedPeer('sock-guest', 'mod-room').state).toBe('connected');

    const removed = await service.kickPeer('sock-mod', 'mod-room', patJoin.self.peerId);
    expect(removed.targetPeerId).toBe(patJoin.self.peerId);
    expect(() => service.assertJoinedPeer('sock-pat', 'mod-room')).toThrow();
  });

  it('rejects role changes from anyone other than the host', async () => {
    const { service } = createModeratorService();
    await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'mod-room' });
    const patJoin = await service.joinRoom('sock-pat', participantIdentity, {
      roomSlug: 'mod-room',
    });
    await service.joinRoom('sock-mod', modAIdentity, { roomSlug: 'mod-room' });

    await expect(
      service.setParticipantRole('sock-pat', 'mod-room', patJoin.self.peerId, 'MODERATOR'),
    ).rejects.toThrow('Only the host can change participant roles');

    await service.setParticipantRole('sock-host', 'mod-room', patJoin.self.peerId, 'MODERATOR');
    await expect(
      service.setParticipantRole('sock-pat', 'mod-room', patJoin.self.peerId, 'PARTICIPANT'),
    ).rejects.toThrow('Only the host can change participant roles');
  });

  it('prevents a moderator from changing roles, removing the host, or removing another moderator', async () => {
    const { service } = createModeratorService();
    const hostJoin = await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'mod-room' });
    const modA = await service.joinRoom('sock-mod-a', modAIdentity, { roomSlug: 'mod-room' });
    const modB = await service.joinRoom('sock-mod-b', modBIdentity, { roomSlug: 'mod-room' });
    const patJoin = await service.joinRoom('sock-pat', participantIdentity, {
      roomSlug: 'mod-room',
    });

    await service.setParticipantRole('sock-host', 'mod-room', modA.self.peerId, 'MODERATOR');
    await service.setParticipantRole('sock-host', 'mod-room', modB.self.peerId, 'MODERATOR');

    // A moderator cannot change roles.
    await expect(
      service.setParticipantRole('sock-mod-a', 'mod-room', patJoin.self.peerId, 'MODERATOR'),
    ).rejects.toThrow('Only the host can change participant roles');

    // A moderator cannot remove the host.
    await expect(service.kickPeer('sock-mod-a', 'mod-room', hostJoin.self.peerId)).rejects.toThrow(
      'The host cannot be removed',
    );

    // A moderator cannot remove another moderator.
    await expect(service.kickPeer('sock-mod-a', 'mod-room', modB.self.peerId)).rejects.toThrow(
      'Moderators can only remove participants',
    );

    // The host role cannot be changed (including self-demotion).
    await expect(
      service.setParticipantRole('sock-host', 'mod-room', hostJoin.self.peerId, 'PARTICIPANT'),
    ).rejects.toThrow('The host role cannot be changed');

    // The host can demote a moderator back to participant.
    const demoted = await service.setParticipantRole(
      'sock-host',
      'mod-room',
      modA.self.peerId,
      'PARTICIPANT',
    );
    expect(demoted.role).toBe('PARTICIPANT');
    expect(service.assertJoinedPeer('sock-mod-a', 'mod-room').role).toBe('PARTICIPANT');
  });
});

describe('SignalingService participant management (blocks, mute, permissions)', () => {
  const hostIdentity = {
    kind: 'user' as const,
    userId: 'host-1',
    email: 'host@example.com',
    displayName: 'Host',
  };
  const patIdentity = {
    kind: 'user' as const,
    userId: 'user-pat',
    email: 'pat@example.com',
    displayName: 'Pat',
  };
  const modIdentity = {
    kind: 'user' as const,
    userId: 'user-mod',
    email: 'mod@example.com',
    displayName: 'Mod',
  };
  const otherIdentity = {
    kind: 'user' as const,
    userId: 'user-other',
    email: 'other@example.com',
    displayName: 'Other',
  };
  const guestIdentity = {
    kind: 'guest' as const,
    roomId: 'room-pm',
    slug: 'pm-room',
    guestName: 'Guest One',
    jti: 'jti-1',
  };

  interface PmState {
    blocks: { userId?: string; inviteJti?: string }[];
    chatPermission: 'EVERYONE' | 'STAFF';
    screenSharePermission: 'EVERYONE' | 'STAFF';
  }

  function createPmService(partialState?: Partial<PmState>) {
    const state: PmState = {
      blocks: partialState?.blocks ?? [],
      chatPermission: partialState?.chatPermission ?? 'EVERYONE',
      screenSharePermission: partialState?.screenSharePermission ?? 'EVERYONE',
    };
    const prisma = {
      room: {
        findUnique: jest.fn().mockImplementation(() =>
          Promise.resolve({
            id: 'room-pm',
            slug: 'pm-room',
            hostId: 'host-1',
            status: 'OPEN',
            passcodeHash: null,
            waitingRoomEnabled: false,
            chatPermission: state.chatPermission,
            screenSharePermission: state.screenSharePermission,
            expiresAt: null,
          }),
        ),
        update: jest.fn().mockImplementation(
          ({
            data,
          }: {
            data: {
              chatPermission: 'EVERYONE' | 'STAFF';
              screenSharePermission: 'EVERYONE' | 'STAFF';
            };
          }) => {
            state.chatPermission = data.chatPermission;
            state.screenSharePermission = data.screenSharePermission;
            return Promise.resolve(data);
          },
        ),
      },
      roomMember: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
      roomBlock: {
        findMany: jest.fn().mockImplementation(() => Promise.resolve([...state.blocks])),
        upsert: jest
          .fn()
          .mockImplementation(({ create }: { create: { userId?: string; inviteJti?: string } }) => {
            const block: { userId?: string; inviteJti?: string } = {};
            if (create.userId !== undefined) block.userId = create.userId;
            if (create.inviteJti !== undefined) block.inviteJti = create.inviteJti;
            state.blocks.push(block);
            return Promise.resolve({});
          }),
      },
      roomInvite: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
      },
    };

    const service = new SignalingService(
      prisma as unknown as PrismaService,
      undefined as unknown as JwtService,
      undefined as unknown as InviteTokenService,
      { get: () => undefined } as unknown as ConfigService<EnvConfig, true>,
    );

    return { service, prisma, state };
  }

  it('blocks a removed authenticated user from rejoining and persists the block by user id', async () => {
    const { service, prisma, state } = createPmService();
    await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'pm-room' });
    const pat = await service.joinRoom('sock-pat', patIdentity, { roomSlug: 'pm-room' });

    await service.kickPeer('sock-host', 'pm-room', pat.self.peerId);

    expect(prisma.roomBlock.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: { roomId: 'room-pm', userId: 'user-pat' } }),
    );
    expect(state.blocks).toEqual([{ userId: 'user-pat' }]);

    await expect(
      service.joinRoom('sock-pat-2', patIdentity, { roomSlug: 'pm-room' }),
    ).rejects.toThrow('You have been removed from this room');
  });

  it('blocks a removed guest by invite jti even when they rejoin under a new guest name', async () => {
    const { service, state } = createPmService();
    await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'pm-room' });
    const joined = await service.joinRoom('sock-guest', guestIdentity, { roomSlug: 'pm-room' });

    await service.kickPeer('sock-host', 'pm-room', joined.self.peerId);
    expect(state.blocks).toEqual([{ inviteJti: 'jti-1' }]);

    const renamed = { ...guestIdentity, guestName: 'Totally Different Name' };
    await expect(
      service.joinRoom('sock-guest-2', renamed, { roomSlug: 'pm-room' }),
    ).rejects.toThrow('You have been removed from this room');
  });

  it('keeps a block in effect after a simulated API restart (reloaded from PostgreSQL)', async () => {
    const blocks: { userId?: string; inviteJti?: string }[] = [];
    const first = createPmService({ blocks });
    await first.service.joinRoom('sock-host', hostIdentity, { roomSlug: 'pm-room' });
    const pat = await first.service.joinRoom('sock-pat', patIdentity, { roomSlug: 'pm-room' });
    await first.service.kickPeer('sock-host', 'pm-room', pat.self.peerId);

    // Simulated restart: a brand-new service instance with an empty in-memory room map
    // must reload the persisted block from PostgreSQL before admitting anyone.
    const second = createPmService({ blocks });
    await second.service.joinRoom('sock-host-2', hostIdentity, { roomSlug: 'pm-room' });

    await expect(
      second.service.joinRoom('sock-pat-2', patIdentity, { roomSlug: 'pm-room' }),
    ).rejects.toThrow('You have been removed from this room');
  });

  it('refuses to remove (and block) a peer for non-staff participants', async () => {
    const { service, prisma } = createPmService();
    await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'pm-room' });
    await service.joinRoom('sock-pat', patIdentity, { roomSlug: 'pm-room' });
    const other = await service.joinRoom('sock-other', otherIdentity, { roomSlug: 'pm-room' });

    await expect(service.kickPeer('sock-pat', 'pm-room', other.self.peerId)).rejects.toThrow(
      'Only the host or a moderator can perform this action',
    );
    expect(prisma.roomBlock.upsert).not.toHaveBeenCalled();
  });

  it('requires staff for mute requests and never lets a moderator target the host or another moderator', async () => {
    const { service } = createPmService();
    await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'pm-room' });
    const mod = await service.joinRoom('sock-mod', modIdentity, { roomSlug: 'pm-room' });
    const pat = await service.joinRoom('sock-pat', patIdentity, { roomSlug: 'pm-room' });
    await service.setParticipantRole('sock-host', 'pm-room', mod.self.peerId, 'MODERATOR');
    const hostPeerId = service.assertJoinedPeer('sock-host', 'pm-room').peerId;

    // A non-staff participant cannot request a mute at all.
    expect(() => service.requestMute('sock-pat', 'pm-room', mod.self.peerId)).toThrow(
      'Only the host or a moderator can perform this action',
    );

    // Nobody can request a mute from themselves, and the host cannot be asked to mute.
    expect(() => service.requestMute('sock-host', 'pm-room', hostPeerId)).toThrow(
      'You cannot request a mute from yourself',
    );
    expect(() => service.requestMute('sock-mod', 'pm-room', hostPeerId)).toThrow(
      'The host cannot be asked to mute',
    );

    // A moderator cannot request a mute from another moderator.
    const mod2 = await service.joinRoom('sock-mod-2', otherIdentity, { roomSlug: 'pm-room' });
    await service.setParticipantRole('sock-host', 'pm-room', mod2.self.peerId, 'MODERATOR');
    expect(() => service.requestMute('sock-mod', 'pm-room', mod2.self.peerId)).toThrow(
      'Moderators can only request mutes from participants',
    );

    // Staff may request a mute from a participant.
    expect(service.requestMute('sock-host', 'pm-room', mod.self.peerId).targetPeerId).toBe(
      mod.self.peerId,
    );
    expect(service.requestMute('sock-mod', 'pm-room', pat.self.peerId).targetPeerId).toBe(
      pat.self.peerId,
    );

    // The target's response is attributed to the target peer.
    expect(service.respondToMute('sock-pat', 'pm-room', true)).toEqual({
      roomSlug: 'pm-room',
      targetPeerId: pat.self.peerId,
      accepted: true,
    });
  });

  it('enforces host-only permission changes and STAFF-only chat and screen share', async () => {
    const { service, prisma } = createPmService();
    await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'pm-room' });
    const mod = await service.joinRoom('sock-mod', modIdentity, { roomSlug: 'pm-room' });
    await service.joinRoom('sock-pat', patIdentity, { roomSlug: 'pm-room' });
    await service.setParticipantRole('sock-host', 'pm-room', mod.self.peerId, 'MODERATOR');

    // Only the host may change room permissions.
    await expect(
      service.setRoomPermissions('sock-pat', 'pm-room', 'STAFF', 'STAFF'),
    ).rejects.toThrow('Only the host can change room permissions');

    const updated = await service.setRoomPermissions('sock-host', 'pm-room', 'STAFF', 'STAFF');
    expect(updated).toEqual({
      roomSlug: 'pm-room',
      chat: 'STAFF',
      screenShare: 'STAFF',
      byPeerId: service.assertJoinedPeer('sock-host', 'pm-room').peerId,
    });
    expect(prisma.room.update).toHaveBeenCalledWith({
      where: { id: 'room-pm' },
      data: { chatPermission: 'STAFF', screenSharePermission: 'STAFF' },
    });
    expect(service.getRoomPermissions('pm-room')).toEqual({ chat: 'STAFF', screenShare: 'STAFF' });

    // A participant cannot chat or share their screen when the room is STAFF-only.
    expect(() => service.recordChatMessage('sock-pat', 'pm-room', 'hi')).toThrow(
      'Only the host and moderators can send chat messages',
    );
    expect(() => service.setScreenShareState('sock-pat', 'pm-room', true)).toThrow(
      'Only the host and moderators can share their screen',
    );

    // Staff may chat and share their screen.
    expect(service.recordChatMessage('sock-host', 'pm-room', 'host message').text).toBe(
      'host message',
    );
    expect(service.recordChatMessage('sock-mod', 'pm-room', 'mod message').text).toBe(
      'mod message',
    );
    expect(service.setScreenShareState('sock-mod', 'pm-room', true).sharing).toBe(true);
  });

  it('broadcasts raise-hand state for joined peers and rejects outsiders', async () => {
    const { service } = createPmService();
    const hostJoin = await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'pm-room' });
    await service.joinRoom('sock-pat', patIdentity, { roomSlug: 'pm-room' });

    expect(() => service.setHandRaised('sock-outsider', 'pm-room', true)).toThrow(
      'You must join this room before signaling',
    );

    const raised = service.setHandRaised('sock-host', 'pm-room', true);
    expect(raised).toEqual({
      roomSlug: 'pm-room',
      peerId: hostJoin.self.peerId,
      raised: true,
    });
    expect(service.setHandRaised('sock-pat', 'pm-room', false).raised).toBe(false);
  });
});

describe('SignalingService persistent room state (locked, waiting room, moderator roles)', () => {
  type PersistedRole = 'HOST' | 'MODERATOR' | 'PARTICIPANT';

  interface PersistedState {
    locked: boolean;
    waitingRoomEnabled: boolean;
    members: Map<string, PersistedRole>;
  }

  function freshState(): PersistedState {
    return {
      locked: false,
      waitingRoomEnabled: false,
      members: new Map<string, PersistedRole>(),
    };
  }

  function createPersistentService(state: PersistedState) {
    const prisma = {
      room: {
        findUnique: jest.fn().mockImplementation(() =>
          Promise.resolve({
            id: 'room-persist',
            slug: 'persist-room',
            hostId: 'host-1',
            status: 'OPEN',
            passcodeHash: null,
            waitingRoomEnabled: state.waitingRoomEnabled,
            locked: state.locked,
            chatPermission: 'EVERYONE',
            screenSharePermission: 'EVERYONE',
            expiresAt: null,
          }),
        ),
        update: jest
          .fn()
          .mockImplementation(
            ({
              data,
            }: {
              data: { locked?: boolean; waitingRoomEnabled?: boolean };
            }): Promise<unknown> => {
              if (data.locked !== undefined) state.locked = data.locked;
              if (data.waitingRoomEnabled !== undefined) {
                state.waitingRoomEnabled = data.waitingRoomEnabled;
              }
              return Promise.resolve(data);
            },
          ),
      },
      roomMember: {
        findUnique: jest
          .fn()
          .mockImplementation(
            ({ where }: { where: { roomId_userId: { userId: string } } }): Promise<unknown> => {
              const role = state.members.get(where.roomId_userId.userId);
              return Promise.resolve(role ? { role } : null);
            },
          ),
        upsert: jest
          .fn()
          .mockImplementation(
            ({ create }: { create: { userId: string; role: PersistedRole } }): Promise<unknown> => {
              state.members.set(create.userId, create.role);
              return Promise.resolve({});
            },
          ),
      },
      roomBlock: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockResolvedValue({}),
      },
      roomInvite: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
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
  const modIdentity = {
    kind: 'user' as const,
    userId: 'user-mod',
    email: 'mod@example.com',
    displayName: 'Mod',
  };
  const guestIdentity = {
    kind: 'guest' as const,
    roomId: 'room-persist',
    slug: 'persist-room',
    guestName: 'Guest Pat',
    jti: 'jti-persist',
  };

  it('persists the lock flag and restores it after a simulated API restart', async () => {
    const state = freshState();
    const first = createPersistentService(state);
    await first.service.joinRoom('sock-host', hostIdentity, { roomSlug: 'persist-room' });
    await first.service.joinRoom('sock-guest', guestIdentity, { roomSlug: 'persist-room' });

    // Only the host may lock or unlock the room.
    await expect(first.service.setRoomLock('sock-guest', 'persist-room', true)).rejects.toThrow(
      'Only the host can lock or unlock the room',
    );
    expect(first.prisma.room.update).not.toHaveBeenCalled();

    const locked = await first.service.setRoomLock('sock-host', 'persist-room', true);
    expect(locked.locked).toBe(true);
    expect(state.locked).toBe(true);
    expect(first.prisma.room.update).toHaveBeenCalledWith({
      where: { id: 'room-persist' },
      data: { locked: true },
    });

    // Simulated restart: a fresh service with an empty in-memory map must
    // reload the persisted lock from PostgreSQL before admitting anyone.
    const second = createPersistentService(state);
    const hostRejoin = await second.service.joinRoom('sock-host-2', hostIdentity, {
      roomSlug: 'persist-room',
    });
    expect(hostRejoin.locked).toBe(true);

    await expect(
      second.service.joinRoom('sock-guest-2', guestIdentity, { roomSlug: 'persist-room' }),
    ).rejects.toThrow('Room is currently locked by the host');
  });

  it('restores waiting-room and moderator role state after a simulated API restart', async () => {
    const state = freshState();
    const first = createPersistentService(state);
    await first.service.joinRoom('sock-host', hostIdentity, { roomSlug: 'persist-room' });
    const mod = await first.service.joinRoom('sock-mod', modIdentity, { roomSlug: 'persist-room' });

    await first.service.setWaitingRoomEnabled('sock-host', 'persist-room', true);
    await first.service.setParticipantRole(
      'sock-host',
      'persist-room',
      mod.self.peerId,
      'MODERATOR',
    );
    expect(state.waitingRoomEnabled).toBe(true);
    expect(state.members.get('user-mod')).toBe('MODERATOR');

    // Simulated restart: settings and roles must be reloaded from PostgreSQL.
    const second = createPersistentService(state);
    await second.service.joinRoom('sock-host-2', hostIdentity, { roomSlug: 'persist-room' });
    const modRejoin = await second.service.joinRoom('sock-mod-2', modIdentity, {
      roomSlug: 'persist-room',
    });

    // The restored moderator is staff, so they bypass the waiting room.
    expect(modRejoin.admission).toBe('admitted');
    expect(modRejoin.self.role).toBe('MODERATOR');

    // A plain guest still has to wait, but the restored moderator can admit them.
    const guest = await second.service.joinRoom('sock-guest', guestIdentity, {
      roomSlug: 'persist-room',
    });
    expect(guest.admission).toBe('waiting');

    const admitted = await second.service.admitPeer(
      'sock-mod-2',
      'persist-room',
      guest.self.peerId,
    );
    expect(admitted.admitted.admission).toBe('admitted');
  });
});

describe('SignalingService room expiry & invite usage (Stage 5E item 5)', () => {
  interface InviteState {
    jti: string;
    roomId: string;
    maxUses: number | null;
    uses: number;
  }

  const hostIdentity = {
    kind: 'user' as const,
    userId: 'host-1',
    email: 'host@example.com',
    displayName: 'Host',
  };
  const guestIdentity = {
    kind: 'guest' as const,
    roomId: 'room-life',
    slug: 'life-room',
    guestName: 'Guest One',
    jti: 'invite-jti-1',
  };

  function createLifecycleService(options: {
    expiresAt?: Date | null;
    waitingRoomEnabled?: boolean;
    invite?: InviteState | null;
  }) {
    const roomUpdates: Array<{
      where: { id: string };
      data: { status?: string; closedAt?: Date };
    }> = [];
    const prisma = {
      room: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'room-life',
          slug: 'life-room',
          hostId: 'host-1',
          status: 'OPEN',
          passcodeHash: null,
          waitingRoomEnabled: options.waitingRoomEnabled ?? false,
          locked: false,
          chatPermission: 'EVERYONE',
          screenSharePermission: 'EVERYONE',
          expiresAt: options.expiresAt ?? null,
        }),
        update: jest
          .fn()
          .mockImplementation(
            (args: { where: { id: string }; data: { status?: string; closedAt?: Date } }) => {
              roomUpdates.push(args);
              return Promise.resolve({
                id: 'room-life',
                createdAt: new Date('2026-01-01T00:00:00Z'),
              });
            },
          ),
      },
      roomMember: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
      roomBlock: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockResolvedValue({}),
      },
      meetingHistory: {
        upsert: jest.fn().mockResolvedValue({}),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({}),
      },
      roomInvite: {
        findUnique: jest.fn().mockImplementation(() => Promise.resolve(options.invite ?? null)),
        update: jest
          .fn()
          .mockImplementation(({ data }: { data: { uses?: { increment: number } } }) => {
            if (options.invite && data.uses?.increment) {
              options.invite.uses += data.uses.increment;
            }
            return Promise.resolve(options.invite ?? {});
          }),
      },
    };

    const service = new SignalingService(
      prisma as unknown as PrismaService,
      undefined as unknown as JwtService,
      undefined as unknown as InviteTokenService,
      { get: () => undefined } as unknown as ConfigService<EnvConfig, true>,
    );

    return { service, prisma, roomUpdates };
  }

  it('rejects joins into an expired room with ROOM_CLOSED', async () => {
    const { service } = createLifecycleService({ expiresAt: new Date(Date.now() - 1000) });
    await expect(
      service.joinRoom('sock-host', hostIdentity, { roomSlug: 'life-room' }),
    ).rejects.toThrow('Room has expired');
  });

  it('rejects — and does not consume — a guest invite that has reached its max uses', async () => {
    const invite: InviteState = { jti: 'invite-jti-1', roomId: 'room-life', maxUses: 1, uses: 1 };
    const { service, prisma } = createLifecycleService({ invite });
    await expect(
      service.joinRoom('sock-guest', guestIdentity, { roomSlug: 'life-room' }),
    ).rejects.toThrow('This invite link has reached its maximum number of uses');
    expect(prisma.roomInvite.update).not.toHaveBeenCalled();
  });

  it('consumes one invite use per guest and rejects reuse under a new guest name', async () => {
    const invite: InviteState = { jti: 'invite-jti-1', roomId: 'room-life', maxUses: 1, uses: 0 };
    const { service } = createLifecycleService({ invite });

    const admitted = await service.joinRoom('sock-guest', guestIdentity, { roomSlug: 'life-room' });
    expect(admitted.admission).toBe('admitted');
    expect(invite.uses).toBe(1);

    // A blocked/exhausted invite cannot be bypassed by changing the guest display name.
    await expect(
      service.joinRoom(
        'sock-guest-2',
        { ...guestIdentity, guestName: 'Guest Renamed' },
        { roomSlug: 'life-room' },
      ),
    ).rejects.toThrow('This invite link has reached its maximum number of uses');
  });

  it('restores consumed invite usage from PostgreSQL after a simulated API restart', async () => {
    const invite: InviteState = { jti: 'invite-jti-1', roomId: 'room-life', maxUses: 1, uses: 0 };
    const first = createLifecycleService({ invite });
    await first.service.joinRoom('sock-guest', guestIdentity, { roomSlug: 'life-room' });
    expect(invite.uses).toBe(1);

    // Simulated restart: a fresh process/runtime with the same persisted invite row still blocks reuse.
    const second = createLifecycleService({ invite });
    await expect(
      second.service.joinRoom(
        'sock-guest-2',
        { ...guestIdentity, guestName: 'Guest Again' },
        { roomSlug: 'life-room' },
      ),
    ).rejects.toThrow('This invite link has reached its maximum number of uses');
  });

  it('sweeps an expired room: evicts admitted peers and waiters and marks the room CLOSED', async () => {
    const { service, roomUpdates, prisma } = createLifecycleService({
      expiresAt: new Date(Date.now() + 3_600_000),
      waitingRoomEnabled: true,
    });

    await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'life-room' });
    await service.joinRoom('sock-guest-a', guestIdentity, { roomSlug: 'life-room' });
    await service.joinRoom(
      'sock-guest-b',
      { ...guestIdentity, guestName: 'Guest Two' },
      { roomSlug: 'life-room' },
    );
    expect(service.getRoomPeerCount('life-room')).toBe(1);
    expect(service.listWaitingPeers('life-room')).toHaveLength(2);

    const cleaned = await service.sweepExpiredRooms(Date.now() + 3_600_100);
    expect(cleaned).toHaveLength(1);
    expect(cleaned[0]?.roomSlug).toBe('life-room');
    expect([...(cleaned[0]?.socketIds ?? [])].sort()).toEqual(
      ['sock-guest-a', 'sock-guest-b', 'sock-host'].sort(),
    );
    expect(service.getActiveRoomCount()).toBe(0);
    expect(service.getRoomPeerCount('life-room')).toBe(0);
    expect(roomUpdates).toHaveLength(1);
    expect(roomUpdates[0]?.where).toEqual({ id: 'room-life' });
    expect(roomUpdates[0]?.data.status).toBe('CLOSED');
    expect(roomUpdates[0]?.data.closedAt).toBeInstanceOf(Date);
    expect(prisma.meetingHistory.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { roomId: 'room-life' } }),
    );
  });

  it('leaves unexpired rooms untouched during a sweep', async () => {
    const { service, prisma } = createLifecycleService({
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await service.joinRoom('sock-host', hostIdentity, { roomSlug: 'life-room' });

    const cleaned = await service.sweepExpiredRooms(Date.now() + 1000);
    expect(cleaned).toHaveLength(0);
    expect(service.getActiveRoomCount()).toBe(1);
    expect(prisma.room.update).not.toHaveBeenCalled();
  });
});
