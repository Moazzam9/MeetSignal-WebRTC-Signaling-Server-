import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env';
import type { AuthenticatedUser } from '../auth/auth.constants';
import { InviteTokenService } from '../auth/invite-token.service';
import { RateLimitService } from '../common/rate-limit.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { SignalingGateway } from '../signaling/signaling.gateway';
import { CreateInviteDto } from './dto/create-invite.dto';
import { CreateRoomDto } from './dto/create-room.dto';
import { JoinRoomDto } from './dto/join-room.dto';
import { RoomsService } from './rooms.service';

function makeDto<T extends object>(Cls: new () => T, values: Partial<T>): T {
  return Object.assign(new Cls(), values);
}

interface MockRoom {
  id: string;
  slug: string;
  title: string;
  hostId: string;
  status: 'OPEN' | 'CLOSED';
  passcodeHash: string | null;
  waitingRoomEnabled: boolean;
  isSeeded: boolean;
  createdAt: Date;
  closedAt: Date | null;
  expiresAt: Date | null;
  host: { displayName: string };
}

interface MockMember {
  roomId: string;
  userId: string;
  role: 'HOST' | 'MODERATOR' | 'PARTICIPANT';
  joinedAt: Date;
}

describe('RoomsService', () => {
  let service: RoomsService;
  let inviteService: InviteTokenService;
  let rooms: MockRoom[];
  let members: MockMember[];
  let mockPrisma: PrismaService;

  const host: AuthenticatedUser = { id: 'host-1', email: 'host@example.com', displayName: 'Host' };
  const other: AuthenticatedUser = {
    id: 'user-2',
    email: 'other@example.com',
    displayName: 'Other',
  };

  beforeEach(() => {
    rooms = [];
    members = [];

    mockPrisma = {
      room: {
        create: jest.fn(
          ({
            data,
          }: {
            data: {
              slug: string;
              title: string;
              hostId: string;
              passcodeHash: string | null;
              waitingRoomEnabled?: boolean;
              expiresAt?: Date | null;
              members: { create: { userId: string; role: 'HOST' | 'MODERATOR' | 'PARTICIPANT' } };
            };
          }) => {
            const created: MockRoom = {
              id: `room-${String(rooms.length + 1)}`,
              slug: data.slug,
              title: data.title,
              hostId: data.hostId,
              status: 'OPEN',
              passcodeHash: data.passcodeHash,
              waitingRoomEnabled: data.waitingRoomEnabled === true,
              isSeeded: false,
              createdAt: new Date(),
              closedAt: null,
              expiresAt: data.expiresAt ?? null,
              host: { displayName: host.displayName },
            };
            rooms.push(created);
            members.push({
              roomId: created.id,
              userId: data.members.create.userId,
              role: data.members.create.role,
              joinedAt: new Date(),
            });
            return Promise.resolve(created);
          },
        ),
        findMany: jest.fn(
          ({
            where,
          }: {
            where?: {
              status?: 'OPEN' | 'CLOSED';
              isSeeded?: boolean;
              hostId?: string;
              expiresAt?: { lte?: Date };
            };
          } = {}) => {
            const filters = where ?? {};
            const filtered = rooms.filter((r) => {
              if (filters.status !== undefined && r.status !== filters.status) return false;
              if (filters.isSeeded !== undefined && r.isSeeded !== filters.isSeeded) return false;
              if (filters.hostId !== undefined && r.hostId !== filters.hostId) return false;
              if (filters.expiresAt?.lte !== undefined) {
                if (r.expiresAt === null) return false;
                if (r.expiresAt.getTime() > filters.expiresAt.lte.getTime()) return false;
              }
              return true;
            });
            return Promise.resolve(
              filtered.map((r) => ({
                ...r,
                members: members.filter((m) => m.roomId === r.id),
              })),
            );
          },
        ),
        findUnique: jest.fn(({ where }: { where: { slug: string } }) => {
          return Promise.resolve(rooms.find((r) => r.slug === where.slug) ?? null);
        }),
        count: jest.fn(
          ({
            where,
          }: {
            where?: { hostId?: string; status?: 'OPEN' | 'CLOSED'; isSeeded?: boolean };
          } = {}) => {
            const filters = where ?? {};
            const total = rooms.filter((r) => {
              if (filters.hostId !== undefined && r.hostId !== filters.hostId) return false;
              if (filters.status !== undefined && r.status !== filters.status) return false;
              if (filters.isSeeded !== undefined && r.isSeeded !== filters.isSeeded) return false;
              return true;
            }).length;
            return Promise.resolve(total);
          },
        ),
        update: jest.fn(({ where, data }: { where: { id: string }; data: Partial<MockRoom> }) => {
          const room = rooms.find((r) => r.id === where.id);
          if (!room) return Promise.resolve(null);
          Object.assign(room, data);
          return Promise.resolve(room);
        }),
        updateMany: jest.fn(
          ({
            where,
            data,
          }: {
            where: { id: { in: string[] }; status?: 'OPEN' };
            data: Partial<MockRoom>;
          }) => {
            let count = 0;
            for (const room of rooms) {
              if (
                where.id.in.includes(room.id) &&
                (where.status === undefined || room.status === where.status)
              ) {
                Object.assign(room, data);
                count++;
              }
            }
            return Promise.resolve({ count });
          },
        ),
      },
      roomMember: {
        upsert: jest.fn(
          ({
            where,
            create,
            update,
          }: {
            where: { roomId_userId: { roomId: string; userId: string } };
            create: { roomId: string; userId: string; role: 'HOST' | 'MODERATOR' | 'PARTICIPANT' };
            update: { role: 'HOST' | 'MODERATOR' | 'PARTICIPANT' };
          }) => {
            const existing = members.find(
              (m) =>
                m.roomId === where.roomId_userId.roomId && m.userId === where.roomId_userId.userId,
            );
            if (existing) {
              existing.role = update.role;
              return Promise.resolve(existing);
            }
            const created: MockMember = {
              roomId: create.roomId,
              userId: create.userId,
              role: create.role,
              joinedAt: new Date(),
            };
            members.push(created);
            return Promise.resolve(created);
          },
        ),
      },
      meetingHistory: {
        upsert: jest.fn().mockResolvedValue({}),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({}),
      },
      roomInvite: {
        create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'invite-1', uses: 0, ...data }),
        ),
      },
    } as unknown as PrismaService;

    const configService = {
      get: (key: keyof EnvConfig) => {
        if (key === 'INVITE_SIGNING_SECRET') {
          return 'unit-test-invite-signing-secret-32-chars!!';
        }
        if (key === 'MAX_ROOMS_PER_USER') return 10;
        if (key === 'MAX_TOTAL_VISITOR_ROOMS') return 100;
        if (key === 'VISITOR_ROOM_TTL_SECONDS') return 7200;
        if (key === 'ROOM_CREATE_RATE_LIMIT_PER_MINUTE') return 30;
        if (key === 'ROOM_CLEANUP_INTERVAL_MS') return 60000;
        return undefined;
      },
    } as unknown as ConfigService<EnvConfig, true>;

    inviteService = new InviteTokenService(configService);
    service = new RoomsService(mockPrisma, inviteService, configService, new RateLimitService());
  });

  it('enforces passcode verification and host-only close/invite rules', async () => {
    const room = await service.createRoom(
      host,
      makeDto(CreateRoomDto, { title: 'Weekly Sync', passcode: 'secret12' }),
    );
    expect(room.requiresPasscode).toBe(true);
    expect(room.role).toBe('HOST');
    expect(room.waitingRoomEnabled).toBe(false);

    const waitingRoom = await service.createRoom(
      host,
      makeDto(CreateRoomDto, { title: 'Gated Sync', waitingRoomEnabled: true }),
    );
    expect(waitingRoom.waitingRoomEnabled).toBe(true);

    await expect(service.getJoinInfo(room.slug, undefined, undefined)).rejects.toThrow(
      UnauthorizedException,
    );

    await expect(service.joinRoom(room.slug, other, makeDto(JoinRoomDto, {}))).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      service.joinRoom(room.slug, other, makeDto(JoinRoomDto, { passcode: 'wrong' })),
    ).rejects.toThrow(ForbiddenException);

    const joined = await service.joinRoom(
      room.slug,
      other,
      makeDto(JoinRoomDto, { passcode: 'secret12' }),
    );
    expect(joined.role).toBe('PARTICIPANT');
    expect(joined.guest).toBe(false);

    // Other user cannot create invites or close host's room
    await expect(
      service.createInvite(room.slug, other, makeDto(CreateInviteDto, {})),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.closeRoom(room.slug, other)).rejects.toThrow(ForbiddenException);

    // Host creates signed guest invite
    const invite = await service.createInvite(
      room.slug,
      host,
      makeDto(CreateInviteDto, { expiresInSeconds: 600 }),
    );
    await expect(
      service.joinRoom(
        room.slug,
        undefined,
        makeDto(JoinRoomDto, {
          inviteToken: invite.inviteToken,
          passcode: 'secret12',
        }),
      ),
    ).rejects.toThrow(BadRequestException);

    const guestJoin = await service.joinRoom(
      room.slug,
      undefined,
      makeDto(JoinRoomDto, {
        inviteToken: invite.inviteToken,
        passcode: 'secret12',
        guestName: 'Guest Pat',
      }),
    );
    expect(guestJoin.guest).toBe(true);
    expect(guestJoin.role).toBe('PARTICIPANT');

    // Host closes room -> joining & new invites fail
    const closed = await service.closeRoom(room.slug, host);
    expect(closed.status).toBe('CLOSED');

    await expect(
      service.joinRoom(room.slug, other, makeDto(JoinRoomDto, { passcode: 'secret12' })),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.createInvite(room.slug, host, makeDto(CreateInviteDto, {})),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects closing a room from a promoted moderator (only the host may close)', async () => {
    const room = await service.createRoom(host, makeDto(CreateRoomDto, { title: 'Mod Close' }));
    members.push({
      roomId: room.id,
      userId: other.id,
      role: 'MODERATOR',
      joinedAt: new Date(),
    });

    await expect(service.closeRoom(room.slug, other)).rejects.toThrow(ForbiddenException);
    const info = await service.getJoinInfo(room.slug, host, undefined);
    expect(info.status).toBe('OPEN');

    const closed = await service.closeRoom(room.slug, host);
    expect(closed.status).toBe('CLOSED');
  });

  it('forbids closing a protected seeded demo room', async () => {
    const room = await service.createRoom(host, makeDto(CreateRoomDto, { title: 'Seeded Demo' }));
    const seeded = rooms.find((r) => r.id === room.id);
    if (!seeded) throw new Error('Seeded room not found in mock store');
    seeded.isSeeded = true;

    await expect(service.closeRoom(room.slug, host)).rejects.toThrow(ForbiddenException);
    const info = await service.getJoinInfo(room.slug, host, undefined);
    expect(info.status).toBe('OPEN');
  });

  it('enforces the per-user active room cap', async () => {
    const capService = new RoomsService(
      mockPrisma,
      inviteService,
      {
        get: (key: keyof EnvConfig) => {
          if (key === 'INVITE_SIGNING_SECRET') return 'unit-test-invite-signing-secret-32-chars!!';
          if (key === 'MAX_ROOMS_PER_USER') return 1;
          if (key === 'MAX_TOTAL_VISITOR_ROOMS') return 100;
          if (key === 'VISITOR_ROOM_TTL_SECONDS') return 7200;
          if (key === 'ROOM_CREATE_RATE_LIMIT_PER_MINUTE') return 30;
          return undefined;
        },
      } as unknown as ConfigService<EnvConfig, true>,
      new RateLimitService(),
    );

    await capService.createRoom(host, makeDto(CreateRoomDto, { title: 'First Room' }));
    await expect(
      capService.createRoom(host, makeDto(CreateRoomDto, { title: 'Second Room' })),
    ).rejects.toThrow(ForbiddenException);
  });

  it('enforces the total visitor-created room cap', async () => {
    const capService = new RoomsService(
      mockPrisma,
      inviteService,
      {
        get: (key: keyof EnvConfig) => {
          if (key === 'INVITE_SIGNING_SECRET') return 'unit-test-invite-signing-secret-32-chars!!';
          if (key === 'MAX_ROOMS_PER_USER') return 10;
          if (key === 'MAX_TOTAL_VISITOR_ROOMS') return 1;
          if (key === 'VISITOR_ROOM_TTL_SECONDS') return 7200;
          if (key === 'ROOM_CREATE_RATE_LIMIT_PER_MINUTE') return 30;
          return undefined;
        },
      } as unknown as ConfigService<EnvConfig, true>,
      new RateLimitService(),
    );

    await capService.createRoom(host, makeDto(CreateRoomDto, { title: 'Only Room' }));
    await expect(
      capService.createRoom(other, makeDto(CreateRoomDto, { title: 'Overflow Room' })),
    ).rejects.toThrow(ForbiddenException);
  });

  it('returns 429 when the per-user room creation rate limit is exceeded', async () => {
    const rateService = new RoomsService(
      mockPrisma,
      inviteService,
      {
        get: (key: keyof EnvConfig) => {
          if (key === 'INVITE_SIGNING_SECRET') return 'unit-test-invite-signing-secret-32-chars!!';
          if (key === 'MAX_ROOMS_PER_USER') return 10;
          if (key === 'MAX_TOTAL_VISITOR_ROOMS') return 100;
          if (key === 'VISITOR_ROOM_TTL_SECONDS') return 7200;
          if (key === 'ROOM_CREATE_RATE_LIMIT_PER_MINUTE') return 1;
          return undefined;
        },
      } as unknown as ConfigService<EnvConfig, true>,
      new RateLimitService(),
    );

    await rateService.createRoom(host, makeDto(CreateRoomDto, { title: 'First' }));
    await expect(
      rateService.createRoom(host, makeDto(CreateRoomDto, { title: 'Second' })),
    ).rejects.toThrow('You are creating rooms too quickly');
  });

  it('closes expired visitor-created rooms and evicts peers', async () => {
    const evictSpy = jest.fn();
    const mockGateway = { evictRoomOnClose: evictSpy } as unknown as SignalingGateway;

    const cleanupService = new RoomsService(
      mockPrisma,
      inviteService,
      {
        get: (key: keyof EnvConfig) => {
          if (key === 'INVITE_SIGNING_SECRET') return 'unit-test-invite-signing-secret-32-chars!!';
          if (key === 'MAX_ROOMS_PER_USER') return 10;
          if (key === 'MAX_TOTAL_VISITOR_ROOMS') return 100;
          if (key === 'VISITOR_ROOM_TTL_SECONDS') return 7200;
          if (key === 'ROOM_CREATE_RATE_LIMIT_PER_MINUTE') return 30;
          if (key === 'ROOM_CLEANUP_INTERVAL_MS') return 60000;
          return undefined;
        },
      } as unknown as ConfigService<EnvConfig, true>,
      new RateLimitService(),
      mockGateway,
    );

    const room = await cleanupService.createRoom(
      host,
      makeDto(CreateRoomDto, { title: 'Expiring Room' }),
    );
    const stored = rooms.find((r) => r.slug === room.slug);
    if (!stored) throw new Error('Expiring room not found in mock store');
    stored.expiresAt = new Date(Date.now() - 1000);

    const result = await cleanupService.cleanupExpiredRooms();
    expect(result.closed).toBe(1);
    expect(stored.status).toBe('CLOSED');
    expect(stored.closedAt).not.toBeNull();
    expect(evictSpy).toHaveBeenCalledWith(room.slug, expect.any(String));
  });

  it('does not close seeded rooms even when expired', async () => {
    const evictSpy = jest.fn();
    const mockGateway = { evictRoomOnClose: evictSpy } as unknown as SignalingGateway;

    const cleanupService = new RoomsService(
      mockPrisma,
      inviteService,
      {
        get: (key: keyof EnvConfig) => {
          if (key === 'INVITE_SIGNING_SECRET') return 'unit-test-invite-signing-secret-32-chars!!';
          if (key === 'MAX_ROOMS_PER_USER') return 10;
          if (key === 'MAX_TOTAL_VISITOR_ROOMS') return 100;
          if (key === 'VISITOR_ROOM_TTL_SECONDS') return 7200;
          if (key === 'ROOM_CREATE_RATE_LIMIT_PER_MINUTE') return 30;
          if (key === 'ROOM_CLEANUP_INTERVAL_MS') return 60000;
          return undefined;
        },
      } as unknown as ConfigService<EnvConfig, true>,
      new RateLimitService(),
      mockGateway,
    );

    const room = await cleanupService.createRoom(
      host,
      makeDto(CreateRoomDto, { title: 'Seeded Room' }),
    );
    const stored = rooms.find((r) => r.slug === room.slug);
    if (!stored) throw new Error('Seeded room not found in mock store');
    stored.isSeeded = true;
    stored.expiresAt = new Date(Date.now() - 1000);

    const result = await cleanupService.cleanupExpiredRooms();
    expect(result.closed).toBe(0);
    expect(stored.status).toBe('OPEN');
    expect(evictSpy).not.toHaveBeenCalled();
  });
});
